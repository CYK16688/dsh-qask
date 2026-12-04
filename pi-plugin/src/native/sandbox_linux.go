// Qask's unprivileged Linux launcher. It uses only the Go standard library and Linux kernel APIs.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

type command struct {
	Root, Cwd, Node, Executable string
	Args, Metadata              []string
	ReadOnly                    bool
}

const stage = "/tmp"

var systemPaths = []string{
	"/usr/bin", "/usr/sbin", "/usr/lib", "/usr/lib64", "/usr/lib32", "/usr/libexec", "/usr/share", "/usr/include",
	"/usr/local/bin", "/usr/local/lib", "/bin", "/sbin", "/lib", "/lib64", "/lib32",
	"/etc/ld.so.cache", "/etc/nsswitch.conf",
}

func inside(parent, child string) bool {
	return parent == child || strings.HasPrefix(child, parent+"/")
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "qask-sandbox:", err)
		os.Exit(125)
	}
}

func main() {
	runtime.LockOSThread()
	if len(os.Args) == 3 && os.Args[1] == "--init" && os.Getpid() == 1 {
		var cmd command
		check(json.Unmarshal([]byte(os.Args[2]), &cmd))
		check(prepare(cmd))
		check(syscall.Exec(cmd.Executable, append([]string{cmd.Executable}, cmd.Args...), os.Environ()))
		return
	}
	if len(os.Args) != 2 {
		check(errors.New("expected one sandbox command"))
	}
	// The kernel kills the entire PID namespace when its init exits, including detached grandchildren.
	child := exec.Command("/proc/self/exe", "--init", os.Args[1])
	child.Stdin, child.Stdout, child.Stderr = os.Stdin, os.Stdout, os.Stderr
	child.SysProcAttr = &syscall.SysProcAttr{
		Cloneflags: syscall.CLONE_NEWUSER | syscall.CLONE_NEWNS | syscall.CLONE_NEWPID |
			syscall.CLONE_NEWNET | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS,
		UidMappings: []syscall.SysProcIDMap{{ContainerID: 0, HostID: os.Getuid(), Size: 1}},
		GidMappings: []syscall.SysProcIDMap{{ContainerID: 0, HostID: os.Getgid(), Size: 1}},
		Pdeathsig:   syscall.SIGKILL,
	}
	err := child.Run()
	var exited *exec.ExitError
	if errors.As(err, &exited) {
		if status := exited.Sys().(syscall.WaitStatus); status.Signaled() {
			os.Exit(128 + int(status.Signal()))
		}
		os.Exit(exited.ExitCode())
	}
	check(err)
}

// Pin sources before mounting a private tmpfs over /tmp. Candidate trees, Node itself and
// metadata may be below /tmp. No staging directory is written to the host, even on SIGKILL.
type source struct {
	file     *os.File
	path     string
	readOnly bool
	device   bool
}

func pin(path string, readOnly, device bool) (source, error) {
	const oPath = 0x200000
	fd, err := syscall.Open(path, oPath|syscall.O_CLOEXEC, 0)
	if err != nil {
		return source{}, err
	}
	return source{os.NewFile(uintptr(fd), path), path, readOnly, device}, nil
}

func bind(s source, create bool) error {
	dest := filepath.Join(stage, s.path)
	if create {
		info, err := s.file.Stat()
		if err != nil {
			return err
		}
		if info.IsDir() {
			if err := os.MkdirAll(dest, 0755); err != nil {
				return err
			}
		} else {
			if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
				return err
			}
			f, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return err
			}
			f.Close()
		}
	}
	src := fmt.Sprintf("/proc/self/fd/%d", s.file.Fd())
	if err := syscall.Mount(src, dest, "", syscall.MS_BIND, ""); err != nil {
		return fmt.Errorf("bind %s: %w", s.path, err)
	}
	var stat syscall.Statfs_t
	if err := syscall.Statfs(dest, &stat); err != nil {
		return err
	}
	// Preserve locked inherited mount flags. Only the explicitly mounted device nodes are usable.
	flags := uintptr(stat.Flags) & (syscall.MS_RDONLY | syscall.MS_NOSUID | syscall.MS_NODEV | syscall.MS_NOEXEC |
		syscall.MS_NOATIME | syscall.MS_NODIRATIME | syscall.MS_RELATIME)
	flags |= syscall.MS_BIND | syscall.MS_REMOUNT | syscall.MS_NOSUID
	if !s.device {
		flags |= syscall.MS_NODEV
	}
	if s.readOnly {
		flags |= syscall.MS_RDONLY
	}
	if err := syscall.Mount("", dest, "", flags, ""); err != nil {
		return fmt.Errorf("restrict %s: %w", s.path, err)
	}
	return nil
}

func prepare(cmd command) error {
	if !filepath.IsAbs(cmd.Root) || filepath.Clean(cmd.Root) != cmd.Root || cmd.Root == "/" ||
		!inside(cmd.Root, cmd.Cwd) || !filepath.IsAbs(cmd.Node) || (cmd.Executable != "/bin/bash" && cmd.Executable != cmd.Node) {
		return errors.New("invalid workspace or executable")
	}
	for _, dir := range append([]string{"/proc", "/dev"}, systemPaths...) {
		if inside(dir, cmd.Root) || inside(cmd.Root, dir) {
			return errors.New("workspace overlaps the runtime")
		}
	}
	if inside(cmd.Root, cmd.Node) {
		return errors.New("workspace contains the runtime")
	}
	if err := syscall.Mount("", "/", "", syscall.MS_REC|syscall.MS_PRIVATE, ""); err != nil {
		return err
	}
	var files []source
	defer func() {
		for _, s := range files {
			s.file.Close()
		}
	}()
	add := func(path string, ro, device, optional bool) error {
		s, err := pin(path, ro, device)
		if optional && errors.Is(err, syscall.ENOENT) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("open %s: %w", path, err)
		}
		files = append(files, s)
		return nil
	}
	nodeVisible := false
	for _, path := range systemPaths {
		if err := add(path, true, false, true); err != nil {
			return err
		}
		nodeVisible = nodeVisible || inside(path, cmd.Node)
	}
	if !nodeVisible {
		if err := add(cmd.Node, true, false, false); err != nil {
			return err
		}
	}
	for _, path := range []string{"/dev/null", "/dev/zero", "/dev/full", "/dev/random", "/dev/urandom"} {
		if err := add(path, false, true, false); err != nil {
			return err
		}
	}
	if err := add(cmd.Root, cmd.ReadOnly, false, false); err != nil {
		return err
	}
	metadataAt := len(files)
	for _, path := range cmd.Metadata {
		if filepath.Clean(path) != path || !inside(cmd.Root, path) || !strings.EqualFold(filepath.Base(path), ".git") {
			return errors.New("invalid metadata mount")
		}
		if real, err := filepath.EvalSymlinks(path); err != nil || real != path {
			return errors.New("changed metadata mount")
		}
		if err := add(path, true, false, false); err != nil {
			return err
		}
	}
	if err := syscall.Mount("tmpfs", stage, "tmpfs", syscall.MS_NOSUID|syscall.MS_NODEV, "mode=0755,size=16m"); err != nil {
		return err
	}
	for i, s := range files {
		if err := bind(s, i < metadataAt); err != nil {
			return err
		}
	}
	proc := filepath.Join(stage, "proc")
	if err := os.Mkdir(proc, 0555); err != nil {
		return err
	}
	if err := syscall.Mount("proc", proc, "proc", syscall.MS_RDONLY|syscall.MS_NOSUID|syscall.MS_NODEV|syscall.MS_NOEXEC, ""); err != nil {
		return fmt.Errorf("mount private proc: %w", err)
	}
	if err := os.Chdir(stage); err != nil {
		return err
	}
	if err := syscall.PivotRoot(".", "."); err != nil {
		return err
	}
	if err := syscall.Unmount(".", syscall.MNT_DETACH); err != nil {
		return err
	}
	if err := os.Chdir("/"); err != nil {
		return err
	}
	if err := syscall.Mount("", "/", "", syscall.MS_REMOUNT|syscall.MS_RDONLY|syscall.MS_NOSUID|syscall.MS_NODEV, ""); err != nil {
		return err
	}
	if err := os.Chdir(cmd.Cwd); err != nil {
		return err
	}
	return restrictProcess()
}

func prctl(option, arg, arg3 uintptr) error {
	_, _, errno := syscall.RawSyscall6(syscall.SYS_PRCTL, option, arg, arg3, 0, 0, 0)
	if errno != 0 {
		return errno
	}
	return nil
}

func restrictProcess() error {
	// The mapped uid 0 represents only the caller. Drop every capability before exec and
	// lock root's special capability treatment off across child execs.
	if err := prctl(28, 3, 0); err != nil {
		return err
	} // PR_SET_SECUREBITS: NOROOT | NOROOT_LOCKED
	for cap := uintptr(0); ; cap++ {
		err := prctl(24, cap, 0) // PR_CAPBSET_DROP
		if errors.Is(err, syscall.EINVAL) {
			break
		}
		if err != nil {
			return err
		}
	}
	// Linux v3 capset: effective/permitted/inheritable, low and high words.
	header, caps := [2]uint32{0x20080522, 0}, [6]uint32{}
	if _, _, errno := syscall.RawSyscall(syscall.SYS_CAPSET, uintptr(unsafe.Pointer(&header)), uintptr(unsafe.Pointer(&caps)), 0); errno != 0 {
		return errno
	}
	if err := prctl(38, 1, 0); err != nil {
		return err
	} // PR_SET_NO_NEW_PRIVS
	return installSeccomp()
}

func installSeccomp() error {
	const allow, deny, kill = 0x7fff0000, 0x50000 | uint32(syscall.EPERM), 0x80000000
	var arch, setns uint32
	switch runtime.GOARCH {
	case "amd64":
		arch, setns = 0xc000003e, 308
	case "arm64":
		arch, setns = 0xc00000b7, 268
	default:
		return errors.New("unsupported Linux syscall ABI")
	}
	type ins = syscall.SockFilter
	filter := []ins{{Code: 0x20, K: 4}, {Code: 0x15, Jt: 1, K: arch}, {Code: 6, K: kill}, {Code: 0x20, K: 0}}
	block := func(nr, action uint32) {
		filter = append(filter, ins{Code: 0x15, Jf: 1, K: nr}, ins{Code: 6, K: action})
	}
	if runtime.GOARCH == "amd64" {
		filter = append(filter, ins{Code: 0x45, Jf: 1, K: 0x40000000}, ins{Code: 6, K: deny}) // x32 ABI
		block(86, deny)                                                                       // link; arm64 has only linkat
	}
	for _, nr := range []uint32{syscall.SYS_LINKAT, syscall.SYS_UNSHARE, setns, 425, 426, 427} {
		block(nr, deny) // io_uring can perform link operations without a linkat syscall.
	}
	block(435, 0x50000|uint32(syscall.ENOSYS)) // glibc can fall back to clone for threads.
	const newNamespaces = syscall.CLONE_NEWUSER | syscall.CLONE_NEWNS | syscall.CLONE_NEWPID |
		syscall.CLONE_NEWNET | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS | 0x02000000
	filter = append(filter, ins{Code: 0x15, Jf: 3, K: syscall.SYS_CLONE}, ins{Code: 0x20, K: 16},
		ins{Code: 0x45, Jf: 1, K: newNamespaces}, ins{Code: 6, K: deny}, ins{Code: 6, K: allow})
	program := syscall.SockFprog{Len: uint16(len(filter)), Filter: &filter[0]}
	err := prctl(22, 2, uintptr(unsafe.Pointer(&program))) // PR_SET_SECCOMP, SECCOMP_MODE_FILTER
	runtime.KeepAlive(filter)
	return err
}
