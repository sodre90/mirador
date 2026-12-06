import { describe, expect, test } from "bun:test";
import { DraftUploadStore, type DraftUploadHandlers } from "../web/composer-uploads.ts";
import { placeholder, withoutPlaceholder, type Attachment } from "../web/pasted-images.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harnessFor(store: DraftUploadStore, draftKey = "room:r1") {
  let text = "";
  let attachments: Attachment[] = [];
  const discarded: Attachment[][] = [];
  const pending: { file: File; finish: ReturnType<typeof deferred<string>> }[] = [];

  const handlers: DraftUploadHandlers = {
    upload: (file) => {
      const finish = deferred<string>();
      pending.push({ file, finish });
      return finish.promise;
    },
    discard: (unused) => discarded.push(unused),
    readText: () => text,
    readAttachments: () => attachments,
    addAttachment: (attachment) => {
      attachments = [...attachments, attachment];
    },
    removePlaceholder: (number) => {
      text = withoutPlaceholder(text, number);
    },
    formatError: (file, error) => `Could not attach ${file.name}: ${error instanceof Error ? error.message : String(error)}`,
  };

  const paste = (...names: string[]) => {
    const files = names.map((name) => new File(["png"], name, { type: "image/png" }));
    const prepared = store.prepare(draftKey, files, handlers);
    text = `${text}${prepared.numbers.map((number) => `${placeholder(number)} `).join("")}`;
    const done = prepared.run();
    return { numbers: prepared.numbers, done };
  };

  return {
    paste,
    pending,
    discarded,
    get text() {
      return text;
    },
    set text(next: string) {
      text = next;
    },
    get attachments() {
      return attachments;
    },
    set attachments(next: Attachment[]) {
      attachments = next;
    },
  };
}

describe("DraftUploadStore", () => {
  test("attaches an image that finishes uploading after its composer unmounted", async () => {
    const store = new DraftUploadStore();
    const draft = harnessFor(store, "conv:c1");
    const unsubscribe = store.subscribe("conv:c1", () => {});

    const { numbers, done } = draft.paste("one.png");
    expect(numbers).toEqual([1]);
    expect(store.stateOf("conv:c1")).toEqual({ uploadingNumbers: [1], problem: null });

    unsubscribe();
    draft.pending[0]!.finish.resolve("img-1");
    await done;

    expect(draft.attachments).toEqual([{ number: 1, imageId: "img-1" }]);
    expect(draft.discarded).toEqual([]);
    expect(store.stateOf("conv:c1")).toEqual({ uploadingNumbers: [], problem: null });
  });

  test("keeps uploading state visible on reopen and reserves the next number for a new paste mid-upload", async () => {
    const store = new DraftUploadStore();
    const draft = harnessFor(store, "room:r1");
    const unmount = store.subscribe("room:r1", () => {});

    const first = draft.paste("first.png");
    expect(first.numbers).toEqual([1]);
    unmount();

    // Composer remounts while first upload is still in flight.
    const updates: number[][] = [];
    const unmountAgain = store.subscribe("room:r1", () => updates.push(store.stateOf("room:r1").uploadingNumbers));
    expect(store.stateOf("room:r1")).toEqual({ uploadingNumbers: [1], problem: null });

    const second = draft.paste("second.png");
    expect(second.numbers).toEqual([2]);
    expect(store.stateOf("room:r1").uploadingNumbers).toEqual([1, 2]);

    draft.pending[1]!.finish.resolve("img-2");
    await second.done;
    expect(store.stateOf("room:r1").uploadingNumbers).toEqual([1]);

    draft.pending[0]!.finish.resolve("img-1");
    await first.done;
    expect(store.stateOf("room:r1").uploadingNumbers).toEqual([]);
    expect(draft.attachments).toEqual([
      { number: 2, imageId: "img-2" },
      { number: 1, imageId: "img-1" },
    ]);
    expect(updates).toEqual([[1, 2], [1], []]);
    unmountAgain();
  });

  test("discards a late image whose placeholder was removed from the draft before upload finished", async () => {
    const store = new DraftUploadStore();
    const draft = harnessFor(store, "room:r1");
    const first = draft.paste("late.png");
    expect(draft.text).toBe("[Image #1] ");

    // User reopens and empties the draft while upload is still in flight.
    draft.text = "";
    draft.pending[0]!.finish.resolve("img-late");
    await first.done;

    expect(draft.attachments).toEqual([]);
    expect(draft.discarded).toEqual([[{ number: 1, imageId: "img-late" }]]);
    expect(store.stateOf("room:r1")).toEqual({ uploadingNumbers: [], problem: null });
  });

  test("removes the placeholder and preserves a late upload error until reopened composer sends or pastes again", async () => {
    const store = new DraftUploadStore();
    const draft = harnessFor(store, "room:r1");
    const unmount = store.subscribe("room:r1", () => {});
    const failed = draft.paste("broken.png");
    draft.text = `see ${draft.text}now`;
    unmount();

    draft.pending[0]!.finish.reject(new Error("too large"));
    await failed.done;

    expect(draft.text).toBe("see now");
    expect(draft.attachments).toEqual([]);
    expect(store.stateOf("room:r1")).toEqual({
      uploadingNumbers: [],
      problem: "Could not attach broken.png: too large",
    });

    // Next paste clears the stale error immediately.
    const next = draft.paste("ok.png");
    expect(store.stateOf("room:r1")).toEqual({ uploadingNumbers: [1], problem: null });
    draft.pending[1]!.finish.resolve("img-ok");
    await next.done;

    // A failure cleared explicitly on send disappears too.
    const failedAgain = draft.paste("again.png");
    draft.pending[2]!.finish.reject(new Error("offline"));
    await failedAgain.done;
    expect(store.stateOf("room:r1").problem).toContain("offline");
    store.clearProblem("room:r1");
    expect(store.stateOf("room:r1")).toEqual({ uploadingNumbers: [], problem: null });
  });

  test("reserves consecutive numbers across both persisted attachments and in-flight uploads", async () => {
    const store = new DraftUploadStore();
    const draft = harnessFor(store, "conv:c2");
    draft.attachments = [{ number: 1, imageId: "existing-1" }];
    const batchA = draft.paste("a.png");
    const batchB = draft.paste("b.png", "c.png");
    expect(batchA.numbers).toEqual([2]);
    expect(batchB.numbers).toEqual([3, 4]);
    expect(store.stateOf("conv:c2").uploadingNumbers).toEqual([2, 3, 4]);

    draft.pending.forEach(({ finish }, index) => finish.resolve(`img-${index + 2}`));
    await Promise.all([batchA.done, batchB.done]);
    expect(store.stateOf("conv:c2").uploadingNumbers).toEqual([]);
  });
});
