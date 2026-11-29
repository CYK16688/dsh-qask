// ../workbench-ui/src/settings-overlay.ts
function createSettingsOverlay(React, Modal) {
  const h = React.createElement;
  return function SettingsOverlay({ children, onClose }) {
    const dialog = React.useRef(null);
    React.useEffect(() => {
      if (Modal) return;
      const previous = globalThis.document?.activeElement;
      dialog.current?.showModal?.();
      return () => {
        dialog.current?.close?.();
        previous?.focus?.();
      };
    }, []);
    const props = { className: "dsh-comparison__settings-modal", "aria-label": "\u8BF7\u5916\u63F4\u8BBE\u7F6E" };
    return Modal ? h(Modal, { ...props, open: true, title: "\u8BF7\u5916\u63F4\u8BBE\u7F6E", headless: true, backdropBlur: false, shortcutModal: true, onClose }, children) : h("dialog", {
      ...props,
      ref: dialog,
      onCancel: (event) => {
        event.preventDefault();
        onClose();
      },
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose();
      }
    }, children);
  };
}

export {
  createSettingsOverlay
};
