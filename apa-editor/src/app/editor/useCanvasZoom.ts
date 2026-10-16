import { useEffect, useRef, useSyncExternalStore } from 'react';

export const CANVAS_ZOOM_MIN = 0.5;
export const CANVAS_ZOOM_MAX = 3;
export const CANVAS_ZOOM_STEP = 0.1;
const STORAGE_KEY = 'apa-canvas-zoom';
/** Pausa tras el último paso de rueda antes de fijar el zoom real (reflujo del documento). */
const GESTURE_COMMIT_DELAY_MS = 140;

const PAN_READY_CLASSES = ['cursor-grab', 'select-none', '[&_*]:cursor-grab'];
const PANNING_CLASSES = ['cursor-grabbing', 'select-none', '[&_*]:cursor-grabbing'];

interface ZoomGesture {
  // Punto del contenido (px locales sin zoom) que debe quedar fijo bajo el cursor.
  contentX: number;
  contentY: number;
  // Posición de ese punto dentro del área visible del lienzo.
  viewportX: number;
  viewportY: number;
}

export interface CanvasZoomController {
  getZoom: () => number;
  subscribe: (listener: () => void) => () => void;
  zoomTo: (value: number, viewportPoint?: { x: number; y: number }) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  /** Callback ref del contenedor de páginas que recibe el zoom. */
  setPagesElement: (element: HTMLDivElement | null) => void;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName);
}

function clampZoom(value: number): number {
  return Math.round(Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, value)) * 100) / 100;
}

/**
 * Zoom del lienzo: Ctrl/Cmd + rueda (o pellizco) sobre el lienzo, Ctrl/Cmd + (+, -, 0) con el puntero
 * encima, y controles explícitos. Con Espacio mantenido, arrastrar desplaza la vista (mano).
 *
 * Todo se aplica directamente al DOM para no volver a renderizar el editor en cada paso. Durante un
 * gesto de rueda solo se escala con `transform` (compuesto en GPU, fluido); al terminar se fija la
 * propiedad `zoom` real, que reajusta el área desplazable, y se corrige el scroll para no saltar.
 */
export function useCanvasZoom(scrollRef: React.RefObject<HTMLElement | null>): CanvasZoomController {
  const controllerRef = useRef<CanvasZoomController | null>(null);

  if (!controllerRef.current) {
    const listeners = new Set<() => void>();
    let committed = 1; // Zoom aplicado con la propiedad `zoom`.
    let target = 1; // Zoom visible (committed × escala temporal del gesto).
    let pages: HTMLDivElement | null = null;
    let gesture: ZoomGesture | null = null;
    let frame = 0;
    let commitTimer: ReturnType<typeof setTimeout> | undefined;

    const notify = () => listeners.forEach(listener => listener());

    const applyCommitted = () => {
      if (!pages) return;
      pages.style.zoom = committed === 1 ? '' : String(committed);
      pages.dataset.zoomed = committed > 1 ? 'true' : 'false';
    };

    const beginGesture = (viewportPoint?: { x: number; y: number }) => {
      const scroller = scrollRef.current;
      if (!scroller || !pages) return;
      const scrollerRect = scroller.getBoundingClientRect();
      const pagesRect = pages.getBoundingClientRect();
      // Sin punto explícito se conserva el centro visible del lienzo.
      const x = viewportPoint?.x ?? scrollerRect.left + scrollerRect.width / 2;
      const y = viewportPoint?.y ?? scrollerRect.top + scrollerRect.height / 2;
      gesture = {
        contentX: (x - pagesRect.left) / committed,
        contentY: (y - pagesRect.top) / committed,
        viewportX: x - scrollerRect.left,
        viewportY: y - scrollerRect.top,
      };
      pages.style.transformOrigin = `${gesture.contentX}px ${gesture.contentY}px`;
      pages.style.willChange = 'transform';
    };

    const paintGesture = () => {
      frame = 0;
      if (pages) pages.style.transform = target === committed ? '' : `scale(${target / committed})`;
    };

    const commit = () => {
      clearTimeout(commitTimer);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      const scroller = scrollRef.current;
      committed = target;
      if (pages) {
        pages.style.transform = '';
        pages.style.transformOrigin = '';
        pages.style.willChange = '';
      }
      applyCommitted();
      if (gesture && scroller && pages) {
        const scrollerRect = scroller.getBoundingClientRect();
        const pagesRect = pages.getBoundingClientRect();
        const pagesLeft = pagesRect.left - scrollerRect.left + scroller.scrollLeft;
        const pagesTop = pagesRect.top - scrollerRect.top + scroller.scrollTop;
        scroller.scrollLeft = pagesLeft + gesture.contentX * committed - gesture.viewportX;
        scroller.scrollTop = pagesTop + gesture.contentY * committed - gesture.viewportY;
      }
      gesture = null;
      try {
        localStorage.setItem(STORAGE_KEY, String(committed));
      } catch {
        // Ignorado: el zoom sigue funcionando sin persistir.
      }
    };

    const zoomTo = (value: number, viewportPoint?: { x: number; y: number }, smooth = false) => {
      const next = clampZoom(value);
      if (next === target) return;
      if (!gesture) beginGesture(viewportPoint);
      target = next;
      notify();
      if (!smooth) {
        commit();
        return;
      }
      if (!frame) frame = requestAnimationFrame(paintGesture);
      clearTimeout(commitTimer);
      commitTimer = setTimeout(commit, GESTURE_COMMIT_DELAY_MS);
    };

    try {
      const stored = Number(localStorage.getItem(STORAGE_KEY));
      if (Number.isFinite(stored) && stored > 0) committed = target = clampZoom(stored);
    } catch {
      // Sin almacenamiento disponible: se usa 100 %.
    }

    controllerRef.current = {
      getZoom: () => target,
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      zoomTo: (value, viewportPoint) => zoomTo(value, viewportPoint, true),
      zoomIn: () => zoomTo(target + CANVAS_ZOOM_STEP),
      zoomOut: () => zoomTo(target - CANVAS_ZOOM_STEP),
      resetZoom: () => zoomTo(1),
      setPagesElement: element => {
        if (element === pages) return;
        // Un gesto a medias se fija antes de cambiar de contenedor (p. ej. lienzo vacío → páginas).
        if (gesture) commit();
        // React puede reutilizar el nodo anterior para otra cosa (el lienzo vacío pasa a ser el
        // contenedor de medición): sin limpiarlo, mediría con el zoom y descuadraría la paginación.
        if (pages) {
          pages.style.zoom = '';
          pages.style.transform = '';
          pages.style.transformOrigin = '';
          pages.style.willChange = '';
          delete pages.dataset.zoomed;
        }
        pages = element;
        applyCommitted();
      },
    };
  }

  const controller = controllerRef.current;

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let hovering = false;
    let spaceHeld = false;
    let panning = false;

    const setPanClasses = () => {
      scroller.classList.remove(...PAN_READY_CLASSES, ...PANNING_CLASSES);
      if (panning) scroller.classList.add(...PANNING_CLASSES);
      else if (spaceHeld) scroller.classList.add(...PAN_READY_CLASSES);
    };

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      // Evita el zoom del navegador; los trackpads envían el pellizco como Ctrl + rueda con deltas finos.
      event.preventDefault();
      const delta = Math.max(-120, Math.min(120, event.deltaY * (event.deltaMode === 1 ? 33 : 1)));
      controller.zoomTo(controller.getZoom() * Math.exp(-delta * 0.002), { x: event.clientX, y: event.clientY });
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        if (isTypingTarget(event.target) || (!spaceHeld && !hovering)) return;
        // Evita que Espacio desplace la página o active el botón enfocado.
        event.preventDefault();
        if (!spaceHeld) {
          spaceHeld = true;
          setPanClasses();
        }
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || !hovering) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        controller.zoomIn();
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        controller.zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        controller.resetZoom();
      }
    };

    const releaseSpace = () => {
      if (!spaceHeld) return;
      spaceHeld = false;
      setPanClasses();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space' && spaceHeld) {
        event.preventDefault();
        releaseSpace();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (!spaceHeld || event.button !== 0) return;
      event.preventDefault();
      const start = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
      panning = true;
      setPanClasses();
      const handleMove = (moveEvent: PointerEvent) => {
        scroller.scrollLeft = start.left - (moveEvent.clientX - start.x);
        scroller.scrollTop = start.top - (moveEvent.clientY - start.y);
      };
      const handleUp = () => {
        panning = false;
        setPanClasses();
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleUp);
      };
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleUp);
    };

    // El clic que termina un arrastre no debe seleccionar ni limpiar resaltados del lienzo.
    const handleClickCapture = (event: MouseEvent) => {
      if (!spaceHeld) return;
      event.stopPropagation();
      event.preventDefault();
    };

    const handleEnter = () => { hovering = true; };
    const handleLeave = () => { hovering = false; };

    scroller.addEventListener('wheel', handleWheel, { passive: false });
    scroller.addEventListener('pointerenter', handleEnter);
    scroller.addEventListener('pointerleave', handleLeave);
    scroller.addEventListener('pointerdown', handlePointerDown);
    scroller.addEventListener('click', handleClickCapture, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      scroller.removeEventListener('wheel', handleWheel);
      scroller.removeEventListener('pointerenter', handleEnter);
      scroller.removeEventListener('pointerleave', handleLeave);
      scroller.removeEventListener('pointerdown', handlePointerDown);
      scroller.removeEventListener('click', handleClickCapture, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, [scrollRef, controller]);

  return controller;
}

/** Nivel de zoom para la UI que lo muestra, sin volver a renderizar el editor completo. */
export function useCanvasZoomValue(controller: CanvasZoomController): number {
  return useSyncExternalStore(controller.subscribe, controller.getZoom, () => 1);
}
