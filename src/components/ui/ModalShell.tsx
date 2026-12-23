import { createEffect, onCleanup, Show, type JSX } from "solid-js";

export type ModalSize = "sm" | "md" | "lg" | "xl" | "2xl";

export interface ModalShellProps {
  isOpen: boolean;
  onClose: () => void;
  preventClose?: boolean;
  titleId?: string;
  ariaLabel?: string;
  size?: ModalSize;
  class?: string;
  header?: JSX.Element;
  footer?: JSX.Element;
  children: JSX.Element;
}

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: "max-w-[400px]",
  md: "max-w-[520px]",
  lg: "max-w-[680px]",
  xl: "max-w-[820px]",
  "2xl": "max-w-4xl",
};

/**
 * Accessible modal dialog shell built on native `<dialog>` (`showModal()`),
 * providing top-layer rendering, background `inert`ness, Escape handling,
 * backdrop click dismissal, and automatic focus restoration on close.
 */
export function ModalShell(props: ModalShellProps) {
  let dialogRef: HTMLDialogElement | undefined;
  let previousActiveElement: HTMLElement | null = null;

  createEffect(() => {
    const dialog = dialogRef;
    if (!dialog) return;

    if (props.isOpen) {
      if (!dialog.open) {
        previousActiveElement =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
      if (previousActiveElement && previousActiveElement.isConnected) {
        previousActiveElement.focus();
      }
      previousActiveElement = null;
    }
  });

  onCleanup(() => {
    if (dialogRef?.open) {
      dialogRef.close();
    }
  });

  const handleCancel = (e: Event) => {
    if (props.preventClose) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    props.onClose();
  };

  const handleBackdropClick = (e: MouseEvent) => {
    if (props.preventClose) return;
    if (e.target === dialogRef) {
      props.onClose();
    }
  };

  const sizeClass = () => SIZE_CLASSES[props.size ?? "md"];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={props.titleId}
      aria-label={props.ariaLabel}
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      class={`m-auto w-[calc(100vw-2rem)] ${sizeClass()} open:flex open:flex-col rounded-xl border border-border-subtle bg-bg-elevated text-text-primary shadow-2xl p-0 backdrop:bg-black/70 backdrop:backdrop-blur-xs focus-visible:outline-none ${props.class ?? ""}`}
    >
      <div
        class="flex flex-col flex-auto min-h-0 max-h-[88vh] overflow-hidden rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <Show when={props.header}>{props.header}</Show>
        {props.children}
        <Show when={props.footer}>{props.footer}</Show>
      </div>
    </dialog>
  );
}
