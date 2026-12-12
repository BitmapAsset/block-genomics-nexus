/**
 * The WebGL 2 probe that runs before the 3D scene mounts: a missing context, a throwing context request or a throwing
 * document all mean "no 3D"; a context means "3D", and the probe hands that context back at once.
 */
import { attachContextLossHandler, webgl2Available } from '@/components/nexus/world/gl-support';

type Doc = Pick<Document, 'createElement'>;

function docWith(getContext: () => unknown): Doc {
  return { createElement: (() => ({ getContext })) as unknown as Document['createElement'] };
}

describe('webgl2Available', () => {
  it('is false when the browser gives no WebGL 2 context', () => {
    const getContext = jest.fn(() => null);
    expect(webgl2Available(docWith(getContext))).toBe(false);
    expect(getContext).toHaveBeenCalledWith('webgl2');
  });

  it('is true for a context, and releases that context once', () => {
    const loseContext = jest.fn();
    const getExtension = jest.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null));
    expect(webgl2Available(docWith(() => ({ getExtension })))).toBe(true);
    expect(getExtension).toHaveBeenCalledWith('WEBGL_lose_context');
    expect(loseContext).toHaveBeenCalledTimes(1);
  });

  it('is false when the context request throws', () => {
    expect(webgl2Available(docWith(() => { throw new Error('blocked'); }))).toBe(false);
  });

  it('is false when the document cannot make a canvas', () => {
    const doc = { createElement: (() => { throw new Error('no canvas'); }) as unknown as Document['createElement'] };
    expect(webgl2Available(doc)).toBe(false);
  });
});

function fakeCanvas() {
  const listeners = new Set<(event: Event) => void>();
  const addEventListener = jest.fn((type: 'webglcontextlost', fn: (event: Event) => void) => {
    if (type === 'webglcontextlost') listeners.add(fn);
  });
  const removeEventListener = jest.fn((type: 'webglcontextlost', fn: (event: Event) => void) => {
    if (type === 'webglcontextlost') listeners.delete(fn);
  });
  const fire = () => {
    const preventDefault = jest.fn();
    const event = { preventDefault } as unknown as Event;
    for (const fn of [...listeners]) fn(event);
    return { preventDefault };
  };
  return {
    canvas: { addEventListener, removeEventListener },
    addEventListener,
    removeEventListener,
    fire,
    listenerCount: () => listeners.size,
  };
}

describe('attachContextLossHandler', () => {
  it('calls preventDefault and onLost once on webglcontextlost', () => {
    const target = fakeCanvas();
    const onLost = jest.fn();
    const cleanup = attachContextLossHandler(target.canvas, onLost);

    expect(target.addEventListener).toHaveBeenCalledTimes(1);
    expect(target.addEventListener).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));

    const first = target.fire();
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(onLost).toHaveBeenCalledTimes(1);

    const second = target.fire();
    expect(second.preventDefault).not.toHaveBeenCalled();
    expect(onLost).toHaveBeenCalledTimes(1);

    cleanup();
    expect(target.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('returns a cleanup that removes the listener so later events do nothing', () => {
    const target = fakeCanvas();
    const onLost = jest.fn();
    const cleanup = attachContextLossHandler(target.canvas, onLost);
    const registered = target.addEventListener.mock.calls[0][1];

    expect(target.listenerCount()).toBe(1);
    cleanup();
    expect(target.removeEventListener).toHaveBeenCalledTimes(1);
    expect(target.removeEventListener).toHaveBeenCalledWith('webglcontextlost', registered);
    expect(target.listenerCount()).toBe(0);

    const after = target.fire();
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(onLost).not.toHaveBeenCalled();

    cleanup();
    expect(target.removeEventListener).toHaveBeenCalledTimes(1);
  });
});
