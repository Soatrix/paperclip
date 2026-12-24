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

const mockControl = vi.hoisted(() => ({
  /** Start the mock editor without its editable element, as the real one does. */
  editableReady: false,
}));

vi.mock("./MarkdownEditor", async () => {
  const React = await import("react");
  const MarkdownEditor = React.forwardRef<
    MarkdownEditorRef,
    { value: string; onChange: (next: string) => void }
  >(function MockMarkdownEditor({ onChange }, ref) {
    const [ready, setReady] = React.useState(mockControl.editableReady);
    React.useEffect(() => {
      // The real editor creates its contenteditable after mount, on a later
      // task than the handoff's first poll attempts.
      const timer = setTimeout(() => setReady(true), 5);
      return () => clearTimeout(timer);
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
  it("completes the focus handoff when the editor's editable appears after mount, without recursing on synchronous rAF", async () => {
    const handleChange = vi.fn();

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

    await act(async () => {
      textarea!.focus();
    });

    // The editable appears only after a later task, so the first poll
    // attempts must neither recurse nor abandon the handoff.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    });
    expect(
      container.querySelector('[data-testid="lazy-markdown-editor-fallback"]'),
    ).not.toBeNull();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(
      container.querySelector('[data-testid="lazy-markdown-editor-fallback"]'),
    ).toBeNull();
    const editable = container.querySelector<HTMLDivElement>(
      '[data-testid="mock-editor-editable"]',
    );
    expect(editable).not.toBeNull();
    expect(document.activeElement).toBe(editable);
    expect(handleChange).not.toHaveBeenCalled();
  });
});
