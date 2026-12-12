/** @jest-environment jsdom */
/**
 * World HUD hotkeys (components/nexus/hud/hotkeys): pure mapping for
 * 1 / 2 / 3 / T / ? / H, guards for modifiers, repeat, inputs, and camera
 * keys (Space, W A S D), plus window listener lifecycle in useWorldHotkeys.
 */
import * as React from 'react';
import { fireEvent, render } from '@testing-library/react';
import {
  mapWorldHotkey,
  useWorldHotkeys,
  type WorldHotkeyEvent,
  type WorldHotkeyHandlers,
} from '@/components/nexus/hud/hotkeys';

function makeElement(html: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = html;
  document.body.appendChild(box);
  return box.firstElementChild as HTMLElement;
}

function keyEvent(over: Partial<WorldHotkeyEvent> = {}): WorldHotkeyEvent {
  return {
    code: '',
    key: '',
    target: document.body,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    ...over,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  jest.restoreAllMocks();
});

describe('mapWorldHotkey', () => {
  it.each([
    ['Digit1', keyEvent({ code: 'Digit1', key: '1' }), 'fly'],
    ['Digit2', keyEvent({ code: 'Digit2', key: '2' }), 'walk'],
    ['Digit3', keyEvent({ code: 'Digit3', key: '3' }), 'orbit'],
    ['KeyT', keyEvent({ code: 'KeyT', key: 't' }), 'tour'],
    ['question mark (?)', keyEvent({ code: 'Slash', key: '?' }), 'help'],
    ['KeyH', keyEvent({ code: 'KeyH', key: 'h' }), 'help'],
  ])('%s maps to %s', (_label, ev, want) => {
    expect(mapWorldHotkey(ev)).toBe(want);
  });

  it('returns null when meta, ctrl, or alt is held, or on key repeat', () => {
    expect(mapWorldHotkey(keyEvent({ code: 'Digit1', key: '1', metaKey: true }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Digit2', key: '2', ctrlKey: true }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Digit3', key: '3', altKey: true }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyT', key: 't', repeat: true }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Slash', key: '?', ctrlKey: true }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyH', key: 'h', repeat: true }))).toBeNull();
  });

  it('returns null on focused fields, Space on a button, or defaultPrevented', () => {
    const input = makeElement('<input type="text" />');
    const textarea = makeElement('<textarea></textarea>');
    const select = makeElement('<select><option>a</option></select>');
    const editable = makeElement('<div contenteditable="true">text</div>');
    const button = makeElement('<button type="button">Fly</button>');

    expect(mapWorldHotkey(keyEvent({ code: 'Digit1', key: '1', target: input }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyT', key: 't', target: textarea }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyH', key: 'h', target: select }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Slash', key: '?', target: editable }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Space', key: ' ', target: button }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'Digit1', key: '1', defaultPrevented: true }))).toBeNull();
  });

  it('never handles Space or W A S D', () => {
    expect(mapWorldHotkey(keyEvent({ code: 'Space', key: ' ' }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyW', key: 'w' }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyA', key: 'a' }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyS', key: 's' }))).toBeNull();
    expect(mapWorldHotkey(keyEvent({ code: 'KeyD', key: 'd' }))).toBeNull();
  });
});

describe('useWorldHotkeys', () => {
  function Harness({ handlers, enabled }: { handlers: WorldHotkeyHandlers; enabled: boolean }) {
    useWorldHotkeys(handlers, enabled);
    return null;
  }

  it('dispatches handlers when enabled and removes its window listener on unmount', () => {
    const addSpy = jest.spyOn(window, 'addEventListener');
    const removeSpy = jest.spyOn(window, 'removeEventListener');
    const handlers = {
      fly: jest.fn(),
      walk: jest.fn(),
      orbit: jest.fn(),
      tour: jest.fn(),
      help: jest.fn(),
    };

    const { unmount } = render(React.createElement(Harness, { handlers, enabled: true }));

    fireEvent.keyDown(window, { code: 'Digit1', key: '1' });
    fireEvent.keyDown(window, { code: 'Digit2', key: '2' });
    fireEvent.keyDown(window, { code: 'Digit3', key: '3' });
    fireEvent.keyDown(window, { code: 'KeyT', key: 't' });
    fireEvent.keyDown(window, { code: 'Slash', key: '?' });
    fireEvent.keyDown(window, { code: 'KeyH', key: 'h' });

    expect(handlers.fly).toHaveBeenCalledTimes(1);
    expect(handlers.walk).toHaveBeenCalledTimes(1);
    expect(handlers.orbit).toHaveBeenCalledTimes(1);
    expect(handlers.tour).toHaveBeenCalledTimes(1);
    expect(handlers.help).toHaveBeenCalledTimes(2);

    const addedKeydown = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1];
    expect(addedKeydown).toBeDefined();

    unmount();

    const removedSame = removeSpy.mock.calls.some(
      ([type, listener]) => type === 'keydown' && listener === addedKeydown,
    );
    expect(removedSame).toBe(true);

    fireEvent.keyDown(window, { code: 'Digit1', key: '1' });
    expect(handlers.fly).toHaveBeenCalledTimes(1);
  });

  it('does not listen while disabled', () => {
    const handlers = { fly: jest.fn(), help: jest.fn() };
    render(React.createElement(Harness, { handlers, enabled: false }));

    fireEvent.keyDown(window, { code: 'Digit1', key: '1' });
    fireEvent.keyDown(window, { code: 'KeyH', key: 'h' });

    expect(handlers.fly).not.toHaveBeenCalled();
    expect(handlers.help).not.toHaveBeenCalled();
  });
});
