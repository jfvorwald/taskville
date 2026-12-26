// M11.18: whether the city can be drawn. Without WebGL 2, or while the drawing is lost, the same
// requests and list stand without it (design "Size, density and access").

let drawable = true;
const listeners = new Set<() => void>();

export const drawing = {
  set(next: boolean): void {
    if (next === drawable) return;
    drawable = next;
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): boolean => drawable,
};

/** Follows the canvas the city is drawn on. The renderer itself asks for the drawing back. */
export function watchDrawing(canvas: HTMLCanvasElement): void {
  canvas.addEventListener("webglcontextlost", () => drawing.set(false));
  canvas.addEventListener("webglcontextrestored", () => drawing.set(true));
}
