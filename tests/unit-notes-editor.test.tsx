// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UnitNotesEditor } from "@/features/units/unit-notes-editor";

const { saveUnitNotes, refresh } = vi.hoisted(() => ({
  saveUnitNotes: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/features/units/unit-notes-action", () => ({ saveUnitNotes }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

type EditorProps = ComponentProps<typeof UnitNotesEditor>;
const unit = { id: "room-1", notes: null };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  saveUnitNotes.mockReset();
  refresh.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(overrides: Partial<EditorProps> = {}) {
  await act(async () =>
    root.render(
      <UnitNotesEditor
        unit={unit}
        locale="zh"
        readOnly={false}
        {...overrides}
      />,
    ),
  );
}

async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

function draft() {
  const textarea = host.querySelector("textarea");
  expect(textarea).not.toBeNull();
  return textarea!;
}

async function typeNote(value: string) {
  await act(async () => {
    const textarea = draft();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("adds a note, displays the saved text immediately and refreshes the selected building", async () => {
  saveUnitNotes.mockResolvedValueOnce({ status: "saved", notes: "到店后联系前台" });
  await render();
  expect(host.textContent).toContain("暂无备注");

  await click("添加备注");
  expect(draft().value).toBe("");
  await typeNote("到店后联系前台");
  await click("保存备注");

  expect(saveUnitNotes).toHaveBeenCalledExactlyOnceWith({
    unitId: unit.id,
    expectedNotes: null,
    notes: "到店后联系前台",
  });
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).toContain("到店后联系前台");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("备注已保存");
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("keeps the draft on conflict and resubmits only after review against the latest note", async () => {
  saveUnitNotes
    .mockResolvedValueOnce({ status: "conflict", notes: "同事补充的备注" })
    .mockResolvedValueOnce({ status: "saved", notes: "我核对后的备注" });
  await render({ unit: { ...unit, notes: "原备注" } });

  await click("修改备注");
  expect(draft().value).toBe("原备注");
  await typeNote("我的草稿");
  await click("保存备注");

  expect(saveUnitNotes).toHaveBeenCalledExactlyOnceWith({
    unitId: unit.id,
    expectedNotes: "原备注",
    notes: "我的草稿",
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("同事补充的备注");
  expect(draft().value).toBe("我的草稿");
  expect(refresh).not.toHaveBeenCalled();

  await typeNote("我核对后的备注");
  await click("核对后保存");

  expect(saveUnitNotes).toHaveBeenCalledTimes(2);
  expect(saveUnitNotes).toHaveBeenLastCalledWith({
    unitId: unit.id,
    expectedNotes: "同事补充的备注",
    notes: "我核对后的备注",
  });
  expect(host.textContent).toContain("我核对后的备注");
});


it("supports repeat editing, cancelling and clearing", async () => {
  await render({unit: {...unit, notes: "原备注"}});
  await click("修改备注");await typeNote("不保存");await click("取消");
  expect(host.textContent).toContain("原备注");expect(saveUnitNotes).not.toHaveBeenCalled();
  await click("修改备注");await typeNote("");
  saveUnitNotes.mockResolvedValueOnce({status:"saved",notes:null});
  await click("保存备注");expect(host.textContent).toContain("暂无备注");
  await click("添加备注");await typeNote("重新添加");
  saveUnitNotes.mockResolvedValueOnce({status:"saved",notes:"重新添加"});
  await click("保存备注");expect(host.textContent).toContain("重新添加");
});
it("changes room without leaking an unsaved draft", async () => {
 await render();await click("添加备注");await typeNote("房间一草稿");
 await render({unit:{id:"room-2",notes:"房间二"}});
 expect(host.querySelector("textarea")).toBeNull();expect(host.textContent).toContain("房间二");
 expect(saveUnitNotes).not.toHaveBeenCalled();
});
it("shows errors and retains the text for retry", async () => {
 await render();await click("添加备注");await typeNote("待保存");
 saveUnitNotes.mockRejectedValueOnce(new Error("offline"));await click("保存备注");
 expect(host.querySelector('[role="alert"]')?.textContent).toContain("暂时无法保存");expect(draft().value).toBe("待保存");
});
it("keeps readonly French notes visible without an edit button", async () => {
 await render({locale:"fr",readOnly:true,unit:{...unit,notes:"Note du propriétaire"}});
 expect(host.textContent).toContain("Note du propriétaire");expect(host.querySelector("button,textarea")).toBeNull();
});
