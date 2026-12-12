/**
 * Whether this browser can give the 3D scene a WebGL 2 context (three r163+ needs WebGL 2). The probe's context is
 * released at once, so it does not hold one of the few contexts a phone allows.
 */
export function webgl2Available(doc: Pick<Document, 'createElement'>): boolean {
  try {
    const canvas = doc.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export interface ContextLossTarget {
  addEventListener(type: 'webglcontextlost', listener: (event: Event) => void): void;
  removeEventListener(type: 'webglcontextlost', listener: (event: Event) => void): void;
}

/**
 * Listen for WebGL context loss on a canvas: prevent the default so the browser allows recovery, notify the caller at
 * most once, and return a cleanup function that detaches the listener.
 */
export function attachContextLossHandler(canvas: ContextLossTarget, onLost: () => void): () => void {
  let active = true;
  const onContextLost = (event: Event) => {
    if (!active) return;
    active = false;
    event.preventDefault();
    canvas.removeEventListener('webglcontextlost', onContextLost);
    onLost();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  return () => {
    if (!active) return;
    active = false;
    canvas.removeEventListener('webglcontextlost', onContextLost);
  };
}
