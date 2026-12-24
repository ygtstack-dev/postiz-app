import { act, render, renderHook, screen } from '@testing-library/react';
import { Toaster, useToaster } from './toaster';

describe('Toaster', () => {
  const show = (text: string) => {
    const { result } = renderHook(() => useToaster());
    act(() => result.current.show(text));
  };
  const wait = (milliseconds: number) =>
    act(() => {
      jest.advanceTimersByTime(milliseconds);
    });

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows a message for 4.2 seconds', () => {
    render(<Toaster />);
    show('Saved');

    wait(4199);
    expect(screen.queryByText('Saved')).not.toBeNull();
    wait(1);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('shows a second message as long as the first one', () => {
    render(<Toaster />);
    show('First');
    wait(3000);
    show('Second');
    expect(screen.queryByText('First')).toBeNull();

    wait(4199);
    expect(screen.queryByText('Second')).not.toBeNull();
    wait(1);
    expect(screen.queryByText('Second')).toBeNull();
  });

  // its animation ends invisible, it runs once for an element
  it('starts the animation again for a second message', () => {
    const { container } = render(<Toaster />);
    show('Same');
    const first = container.firstChild;
    wait(3000);
    show('Same');

    expect(container.firstChild).not.toBeNull();
    expect(container.firstChild).not.toBe(first);
  });

  it('leaves no timer behind when the page is left', () => {
    const { unmount } = render(<Toaster />);
    show('Saved');
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});
