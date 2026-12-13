import { useLayoutEffect, useRef, useState } from "react";

const minimumArticleWidth = 340;
const keyboardStep = 16;

export default function ColumnResizeHandle({ side, label, controls, minimum, onResize }) {
  const handle = useRef(null);
  const drag = useRef(null);
  const [size, setSize] = useState({ width: minimum, maximum: minimum });
  const left = side === "left";
  const direction = left ? 1 : -1;

  useLayoutEffect(() => {
    const divider = handle.current;
    const panel = left ? divider.previousElementSibling : divider.nextElementSibling;
    const article = left ? divider.nextElementSibling : divider.previousElementSibling;
    function measure() {
      const width = Math.round(panel.getBoundingClientRect().width);
      if (!width) return;
      const available = Math.floor(width + article.getBoundingClientRect().width);
      const maximum = Math.max(width, available - minimumArticleWidth);
      setSize((current) =>
        current.width === width && current.maximum === maximum ? current : { width, maximum },
      );
    }
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(article);
    measure();
    return () => observer.disconnect();
  }, [left]);

  function resize(width, maximum) {
    onResize(Math.min(maximum, Math.max(minimum, width)));
  }

  return (
    <div
      ref={handle}
      data-ui={`learning-divider ${side}-divider`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={size.maximum}
      aria-valuenow={size.width}
      aria-valuetext={`${size.width} 像素`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, ...size };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) {
          resize(start.width + direction * (event.clientX - start.startX), start.maximum);
        }
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const step = { ArrowLeft: -keyboardStep, ArrowRight: keyboardStep }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        resize(size.width + direction * step, size.maximum);
      }}
    />
  );
}
