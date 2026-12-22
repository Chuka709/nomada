import { useEffect, useRef } from 'react';

/** Native <dialog>: Esc, фокус барих, backdrop-ийг хөтөч хариуцна. */
export function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const cancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    d.addEventListener('cancel', cancel);
    return () => {
      d.removeEventListener('cancel', cancel);
    };
  }, [onClose]);
  return ref;
}
