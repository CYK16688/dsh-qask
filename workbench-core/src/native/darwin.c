/* Build with Apple clang for arm64 and x86_64. Uses only macOS system APIs. */
#include <errno.h>
#include <fts.h>
#include <fcntl.h>
#include <stdint.h>
#include <libproc.h>
#include <limits.h>
#include <libgen.h>
#include <sandbox.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/proc_info.h>
#include <unistd.h>

static int start_time(const char *text) {
    char *end = NULL;
    long pid = strtol(text, &end, 10);
    struct proc_bsdinfo info;
    if (*text == '\0' || *end || pid <= 0 || pid > INT_MAX ||
        proc_pidinfo((int)pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info))
        return 1;
    /* Match previous on-disk lease identities, which use epoch seconds. */
    printf("%llu\n", (unsigned long long)info.pbi_start_tvsec);
    return 0;
}

struct file_id { uint64_t dev, ino; };
static struct file_id *ids;
static size_t count;
/* Apple libproc's proc_listpidspath uses flavor 22 to skip anonymous VM
   regions. Probe it on our own mapped executable before using it; older
   systems fall back to the public address-by-address flavor. */
enum { REGION_WITH_NEXT_VNODE = 22 };
static int region_flavor = PROC_PIDREGIONPATHINFO;

static int compare_id(const void *a, const void *b) {
    const struct file_id *x = a, *y = b;
    if (x->dev != y->dev) return x->dev < y->dev ? -1 : 1;
    return x->ino == y->ino ? 0 : x->ino < y->ino ? -1 : 1;
}
static int contains(const struct vnode_info *v) {
    struct file_id key = {(uint32_t)v->vi_stat.vst_dev, v->vi_stat.vst_ino};
    return key.ino && bsearch(&key, ids, count, sizeof(*ids), compare_id) != NULL;
}
/* PROC_PIDFDVNODEINFO applies a process-level policy followed by vn_stat on
   the individual vnode. Prove each inventoried vnode is visible to this
   caller under that exact operation. A protected descriptor can then be
   distinguished from a wholly inaccessible process (see check_descriptors).
   Open a symlink itself; never walk through a symlink to a different tree. */
static int verify_visible(const FTSENT *entry) {
    int fd;
    const int flags = O_EVTONLY | O_NONBLOCK | O_CLOEXEC;
    if (S_ISLNK(entry->fts_statp->st_mode)) {
        char buffer[PATH_MAX];
        if (!dirname_r(entry->fts_accpath, buffer)) return -1;
        int parent = open(buffer, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
        if (parent < 0) return -1;
        fd = openat(parent, entry->fts_name, flags | O_SYMLINK);
        close(parent);
    } else {
        fd = open(entry->fts_accpath, flags | O_NOFOLLOW_ANY);
    }
    if (fd < 0) return -1;
    struct vnode_fdinfo v;
    int size = proc_pidfdinfo(getpid(), fd, PROC_PIDFDVNODEINFO, &v, sizeof(v));
    close(fd);
    return size == sizeof(v) && (uint32_t)v.pvi.vi_stat.vst_dev == (uint32_t)entry->fts_statp->st_dev &&
        v.pvi.vi_stat.vst_ino == entry->fts_statp->st_ino ? 0 : -1;
}
static int collect_files(char *root) {
    char *paths[] = {root, NULL};
    struct stat initial;
    if (lstat(root, &initial) || !S_ISDIR(initial.st_mode)) return -1;
    FTS *tree = fts_open(paths, FTS_PHYSICAL | FTS_NOCHDIR | FTS_XDEV, NULL);
    if (!tree) return -1;
    size_t cap = 0;
    for (;;) {
        errno = 0;
        FTSENT *entry = fts_read(tree);
        if (!entry) {
            int failed = errno != 0;
            if (fts_close(tree) || failed) return -1;
            qsort(ids, count, sizeof(*ids), compare_id);
            return 0;
        }
        if (entry->fts_info == FTS_ERR || entry->fts_info == FTS_DNR || entry->fts_info == FTS_NS) break;
        if (entry->fts_info == FTS_DP) continue;
        if (entry->fts_statp->st_dev != initial.st_dev || verify_visible(entry) < 0) break;
        if (count == cap) {
            if (cap > SIZE_MAX / 2 / sizeof(*ids)) break;
            cap = cap ? cap * 2 : 1024;
            void *next = realloc(ids, cap * sizeof(*ids));
            if (!next) break;
            ids = next;
        }
        ids[count++] = (struct file_id){(uint32_t)entry->fts_statp->st_dev, entry->fts_statp->st_ino};
    }
    fts_close(tree);
    return -1;
}
/* libproc's descriptor and fileport lists use the same pair of 32-bit fields.
   Grow on truncation because the process can open more files during the read. */
static int check_descriptors(pid_t pid, int ports) {
    int flavor = ports ? PROC_PIDLISTFILEPORTS : PROC_PIDLISTFDS;
    int capacity = 64;
    for (;;) {
        struct proc_fdinfo *items = calloc((size_t)capacity, sizeof(*items));
        if (!items) return -1;
        int bytes = capacity * (int)sizeof(*items);
        errno = 0;
        int used = proc_pidinfo(pid, flavor, 0, items, bytes);
        if (used >= bytes) {
            free(items);
            if (capacity >= 1048576) return -1;
            capacity *= 2;
            continue;
        }
        if (used <= 0 && errno != ESRCH && errno != ENOENT && errno != EBADF && errno != 0) {
            free(items);
            return -1;
        }
        int restricted = 0, readable = -1;
        for (int i = 0; i < used / (int)sizeof(*items); i++) {
            if (items[i].proc_fdtype != PROX_FDTYPE_VNODE) continue;
            struct vnode_fdinfo v;
            int size;
            if (ports) {
                struct vnode_fdinfowithpath vp;
                size = proc_pidfileportinfo(pid, (uint32_t)items[i].proc_fd, PROC_PIDFILEPORTVNODEPATHINFO, &vp, sizeof(vp));
                if (size == sizeof(vp)) {
                    if (contains(&vp.pvip.vip_vi)) { free(items); return 1; }
                    continue;
                }
            } else {
                size = proc_pidfdinfo(pid, items[i].proc_fd, PROC_PIDFDVNODEINFO, &v, sizeof(v));
                if (size == sizeof(v)) {
                    if (contains(&v.pvi)) { free(items); return 1; }
                    if (readable < 0) readable = items[i].proc_fd;
                    continue;
                }
                if (size <= 0 && (errno == EPERM || errno == EACCES)) {
                    restricted = 1;
                    continue;
                }
            }
            if (size > 0 || (errno != ESRCH && errno != ENOENT && errno != EBADF && errno != EINVAL)) {
                free(items);
                return -1;
            }
        }
        free(items);
        if (restricted) {
            /* A readable fd from this same process, with the same info flavor,
               proves the caller passes the process-level check. Enforce this
               again after scanning and never discard remaining fds at EPERM. */
            struct vnode_fdinfo proof;
            if (readable < 0 || proc_pidfdinfo(pid, readable, PROC_PIDFDVNODEINFO,
                    &proof, sizeof(proof)) != sizeof(proof)) return -1;
            if (contains(&proof.pvi)) return 1;
        }
        return 0;
    }
}
static int check_thread_directories(pid_t pid) {
    struct proc_bsdinfo process;
    int got = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &process, sizeof(process));
    if (got != sizeof(process)) return got <= 0 && errno == ESRCH ? 0 : -1;
    if (!(process.pbi_flags & PROC_FLAG_THCWD)) return 0;
    for (int cap = 64; cap <= 1048576; cap *= 2) {
        uint64_t *threads = calloc((size_t)cap, sizeof(*threads));
        if (!threads) return -1;
        int bytes = cap * (int)sizeof(*threads);
        errno = 0;
        int used = proc_pidinfo(pid, PROC_PIDLISTTHREADS, 0, threads, bytes);
        if (used >= bytes) { free(threads); continue; }
        if (used <= 0) { free(threads); return errno == ESRCH ? 0 : -1; }
        for (int i = 0; i < used / (int)sizeof(*threads); i++) {
            struct proc_threadwithpathinfo dir;
            got = proc_pidinfo(pid, PROC_PIDTHREADPATHINFO, threads[i], &dir, sizeof(dir));
            if (got == sizeof(dir)) {
                if (contains(&dir.pvip.vip_vi)) { free(threads); return 1; }
            } else if (got > 0 || (errno != ESRCH && errno != EINVAL)) { free(threads); return -1; }
        }
        free(threads);
        return 0;
    }
    return -1;
}
static int check_process(pid_t pid) {
    struct proc_vnodepathinfo dirs;
    errno = 0;
    int size = proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &dirs, sizeof(dirs));
    if (size == sizeof(dirs) && (contains(&dirs.pvi_cdir.vip_vi) || contains(&dirs.pvi_rdir.vip_vi))) return 1;
    if (size <= 0 && errno == ESRCH) return 0;
    if (size != sizeof(dirs)) return -1;
    errno = 0;
    int found = check_descriptors(pid, 0);
    if (found) return found;
    errno = 0;
    found = check_descriptors(pid, 1);
    if (found) return found;
    found = check_thread_directories(pid);
    if (found) return found;
    errno = 0;
    uint64_t addr = 0;
    struct proc_regionwithpathinfo region;
    int read;
    while ((read = proc_pidinfo(pid, region_flavor, addr, &region, sizeof(region))) == sizeof(region)) {
        if (contains(&region.prp_vip.vip_vi)) return 1;
        uint64_t next = region.prp_prinfo.pri_address + region.prp_prinfo.pri_size;
        if (next <= addr) return -1;
        addr = next;
    }
    return read <= 0 && (errno == EINVAL || errno == ESRCH || errno == ENOENT) ? 0 : -1;
}
/* Include all processes belonging to the current user, even if an unrelated
   protected fd prevented libproc's volume search from listing that process. */
static int search_pids(char *root, int same_user) {
    for (int cap = 1024; cap <= 1048576; cap *= 2) {
        pid_t *pids = calloc((size_t)cap, sizeof(*pids));
        if (!pids) return -1;
        int bytes = cap * (int)sizeof(*pids);
        errno = 0;
        int used = same_user ? proc_listpids(PROC_UID_ONLY, getuid(), pids, bytes) :
            proc_listpidspath(PROC_ALL_PIDS, 0, root, PROC_LISTPIDSPATH_PATH_IS_VOLUME, pids, bytes);
        if (used < 0 || (same_user && used == 0)) { free(pids); return -1; }
        if (used >= bytes) { free(pids); continue; }
        for (int i = 0; i < used / (int)sizeof(*pids); i++) {
            if (pids[i] <= 0 || pids[i] == getpid()) continue;
            if (!same_user) {
                struct proc_bsdinfo process;
                int got = proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &process, sizeof(process));
                if (got == sizeof(process) && process.pbi_uid == getuid()) continue;
                if (got <= 0 && errno == ESRCH) continue;
            }
            int found = check_process(pids[i]);
            if (found < 0) { free(pids); return -1; }
            if (found) { int pid = pids[i]; free(pids); return pid; }
        }
        free(pids);
        return 0;
    }
    return -1;
}
static int busy(char *root) {
    if (collect_files(root) < 0 || !count) return 1;
    struct proc_regionwithpathinfo self;
    if (proc_pidinfo(getpid(), REGION_WITH_NEXT_VNODE, 0, &self, sizeof(self)) == sizeof(self) &&
        self.prp_vip.vip_vi.vi_stat.vst_ino) region_flavor = REGION_WITH_NEXT_VNODE;
    int pid = search_pids(root, 1);
    if (pid == 0) pid = search_pids(root, 0);
    if (pid < 0) return 1;
    if (pid) printf("%d\n", pid);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 3 && strcmp(argv[1], "start") == 0) return start_time(argv[2]);
    if (argc == 3 && strcmp(argv[1], "busy") == 0 && argv[2][0] == '/') return busy(argv[2]);
    if (argc >= 4 && strcmp(argv[1], "sandbox") == 0 && argv[3][0] == '/') {
        char *error = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        if (sandbox_init(argv[2], 0, &error) != 0) {
            fprintf(stderr, "qask-sandbox: %s\n", error ? error : "could not apply sandbox");
            if (error) sandbox_free_error(error);
            return 125;
        }
#pragma clang diagnostic pop
        execv(argv[3], &argv[3]);
        perror("qask-sandbox: exec");
        return 125;
    }
    return 2;
}
