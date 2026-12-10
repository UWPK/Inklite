export function scrollCentering() {
  let frame = 0;
  return {
    target(scroller: HTMLElement, offset: number): void {
      cancelAnimationFrame(frame);
      const end = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + offset));
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        scroller.scrollTop = end;
        return;
      }
      const animate = () => {
        const distance = end - scroller.scrollTop;
        if (!scroller.isConnected) return;
        if (Math.abs(distance) <= 2) {
          scroller.scrollTop = end;
          return;
        }
        scroller.scrollTop += distance * .27;
        frame = requestAnimationFrame(animate);
      };
      frame = requestAnimationFrame(animate);
    },
    cancel(): void { cancelAnimationFrame(frame); },
  };
}
