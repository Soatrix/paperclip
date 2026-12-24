// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LazyMarkdownEditor,
  __resetLazyMarkdownEditorForTest,
} from "@/components/LazyMarkdownEditor";
import type { MarkdownEditorRef } from "@/components/MarkdownEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockControl = vi.hoisted(() => {
  const listeners: Array<() => void> = [];
  const control = {
    /** Start the mock editor without its editable element, as the real one does. */
    editableReady: false,
    /**
     * Test hook: make the editable element appear now, on the test's signal.
     * A 5 ms timer here used to race the test's fixed 1 ms and 20 ms waits on
     * busy runners; only the test may decide when the editable exists.
     */
    showEditable() {
      if (control.editableReady) return;
      control.editableReady = true;
      for (const listener of listeners.splice(0)) listener();
    },
    /** Mock-internal: call back when the editable appears; returns cleanup. */
    onEditableReady(listener: () => void) {
      if (control.editableReady) {
        listener();
        return () => {};
      }
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  return control;
});

vi.mock("./MarkdownEditor", async () => {
  const React = await import("react");
  const MarkdownEditor = React.forwardRef<
    MarkdownEditorRef,
    { value: string; onChange: (next: string) => void }
  >(function MockMarkdownEditor({ onChange }, ref) {
    const [ready, setReady] = React.useState(mockControl.editableReady);
    React.useEffect(() => {
      // The real editor creates its contenteditable after mount, on a later
      // task than the handoff's first poll attempts. The editable appears
      // only when the test calls mockControl.showEditable() — never on a
      // timer, so no wait in this file can race the editor's readiness.
      return mockControl.onEditableReady(() => setReady(true));
    }, []);
    React.useImperativeHandle(
      ref,
      () => ({
        focus: () => {},
        insertMarkdown: (markdown: string) => {
          onChange(markdown);
        },
        clear: () => {
          onChange("");
        },
      }),
      [onChange],
    );
    if (!ready) {
      return <div data-testid="mock-editor-starting" />;
    }
    return (
      <div>
        <div contentEditable suppressContentEditableWarning data-testid="mock-editor-editable" />
      </div>
    );
  });
  return { MarkdownEditor };
});

describe("LazyMarkdownEditor focus handoff", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    __resetLazyMarkdownEditorForTest();
    mockControl.editableReady = false;
    // Several suites (e.g. SecondaryPagesReadiness.test.tsx) mock rAF to fire
    // the callback synchronously; reproduce that here so the handoff poll
    // cannot rely on rAF yielding a frame.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    __resetLazyMarkdownEditorForTest();
    vi.restoreAllMocks();
  });

  // Regression: the handoff poll re-armed itself with
  // `requestAnimationFrame(tryHandOff)` from inside the rAF callback. With a
  // synchronous rAF mock and an editor whose editable element appears only
  // after mount, that recursed on a single stack until
  // "Maximum call stack size exceeded" escaped as an uncaught error and
  // failed the whole vitest shard (nightly workspaces-a).
  //
  // The test — not a timer — decides when the editable appears, and both the
  // mid-state and the end state are awaited with vi.waitFor. The original
  // fixed 1 ms and 20 ms sleeps raced the mock editor's 5 ms readiness timer
  // on slow runners (PR #106 run 51597714417 and nightly 51614936817 on
  // master 23608e4d, workspaces-a).
  it("completes the focus handoff when the editor's editable appears after mount, without recursing on synchronous rAF", async () => {
    const handleChange = vi.fn();
    const raf = vi.mocked(window.requestAnimationFrame);

    await act(async () => {
      root.render(
        <LazyMarkdownEditor
          value=""
          onChange={handleChange}
          deferLoad="idle-or-focus"
          ariaLabel="handoff editor"
        />,
      );
    });
    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();

    // The mount-time idle upgrade schedules one rAF of its own; from here on
    // every rAF call is a handoff attempt.
    raf.mockClear();

    await act(async () => {
      textarea!.focus();
    });

    // The component does not await the editor module's dynamic import, so
    // poll until the mock editor has mounted and the handoff has begun
    // attempting — all while the editable is still absent. Two rAF calls
    // prove a retry went through the `setTimeout(scheduleAttempt, 0)` guard:
    // the first attempt arms rAF, its synchronous callback finds no editable
    // and re-arms from a fresh task instead of recursing on the same stack.
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="mock-editor-starting"]'),
      ).not.toBeNull();
      expect(raf.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    // The editable has not been shown yet, so the handoff cannot have
    // completed: the fallback textarea must still be live.
    expect(
      container.querySelector('[data-testid="lazy-markdown-editor-fallback"]'),
    ).not.toBeNull();

    // The test decides when the editable appears; no timer can decide first.
    await act(async () => {
      mockControl.showEditable();
    });

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="lazy-markdown-editor-fallback"]'),
      ).toBeNull();
      const editable = container.querySelector<HTMLDivElement>(
        '[data-testid="mock-editor-editable"]',
      );
      expect(editable).not.toBeNull();
      expect(document.activeElement).toBe(editable);
    });
    expect(handleChange).not.toHaveBeenCalled();
  });
});
