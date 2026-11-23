/**
 * 切到學習總導師的對話（mentorSwitch.ts；第 66 輪審查）：
 * 1. [P2] 等白板存檔的舊切換會打斷後來開始的 AI 回合 → 存好時這次切換還算數（沒換畫面、沒開始 AI）才切
 * 2. [P3] 首次開啟總導師時，第二次存檔失敗仍會留下空白對話 → 先存到沒有新修改再建立；建立後存不成功就拿掉
 * 3. [P2] 自動存檔還在排隊就切走 → 存到沒有新修改、也沒有還沒等到的存檔為止，沒有次數上限
 * 4. [P3] 等待切換的對話刪除後，舊請求仍會切過去 → 切過去的那一刻再看一次對話還在不在
 * 5. [P2] 刪除舊對話時，新對話在存好筆記後從清單消失 → 刪除後的換走也排在 serialChain 裡；開著的新對話不拿掉
 * 6. [P2] 刪除前讀到的舊清單比較晚回來，已刪白板又出現 → listApplier：照開始讀的順序放上去，刪掉的不再出現
 */
import { describe, expect, it, vi } from "vitest";
import { createConversationIfEmpty, discardNewConversation, listConversations, type ConversationMeta } from "../mentor/store";
import { MemoryStore } from "../storage/memory";
import { flushUntilClean, leaveDeletedConversation, listApplier, openExistingConversation, openMentorConversation, openNewConversation, serialChain, type BoardSaver, type MentorSwitchDeps } from "./mentorSwitch";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const meta = (id: string): ConversationMeta => ({ id, name: id, createdAt: "2026-11-23T00:00:00.000Z" });
const LOCK = "另一個程式正在使用此檔案 (os error 32)";

/**
 * 假的白板（照 SessionView 的存檔）：dirty = 還有沒存的字；flush 有沒存的就排一筆（dirty 清掉），沒有就回傳最後一筆；
 * autosave() = 打字之後 500ms 的自動存檔；fail = 依序每一筆存檔丟出的錯誤（失敗時恢復「還沒存」）；
 * hold = 之後排的存檔停住，releaseOne / release 依序放行；typeAfter = 每一筆存好之後使用者又打一行（幾次）
 */
function fakeBoard() {
  const s = {
    dirty: false,
    loaded: true,
    fail: [] as (Error | undefined)[],
    hold: false,
    held: [] as Array<() => void>,
    typeAfter: 0,
    jobs: 0,
    last: null as Promise<void> | null,
  };
  const start = () => {
    s.dirty = false;
    s.jobs++;
    const e = s.fail.shift();
    const gate = s.hold ? new Promise<void>((r) => s.held.push(r)) : null;
    const job = (async () => {
      if (gate) await gate;
      if (e) {
        s.dirty = true;
        throw e;
      }
      if (s.typeAfter > 0) {
        s.typeAfter--;
        s.dirty = true;
      }
    })();
    void job.catch(() => undefined);
    s.last = job;
    return job;
  };
  const h: BoardSaver = {
    flush: () => (s.loaded && s.dirty ? start() : (s.last ?? Promise.resolve())),
    pending: () => s.dirty,
    saves: () => s.jobs,
  };
  return {
    s,
    h,
    autosave: () => void ((s.dirty = true), start()),
    releaseOne: () => s.held.shift()?.(),
    release: () => s.held.splice(0).forEach((r) => r()),
  };
}

function deps(list: ConversationMeta[], board: BoardSaver | null, lastId?: string) {
  const shown: Array<[string, boolean]> = [];
  const d: MentorSwitchDeps & { list: ConversationMeta[]; removing: Set<string>; discard: ReturnType<typeof vi.fn> } = {
    list,
    removing: new Set<string>(),
    flushBoard: () => flushUntilClean(() => board),
    reload: vi.fn(async () => ({ list: d.list, lastId })),
    listed: (id: string) => !d.removing.has(id) && d.list.some((c) => c.id === id),
    discard: vi.fn(async (id: string) => {
      d.list = d.list.filter((c) => c.id !== id);
    }),
    show: (id: string, created: boolean) => void shown.push([id, created]),
  };
  return { d, shown };
}

describe("flushUntilClean：存到沒有新修改、也沒有還沒等到的存檔為止", () => {
  it("檢查者的例子：等第一筆時又打一行、自動存檔排進第二筆；第一筆好了還要等第二筆，第二筆遇到檔案鎖就丟出錯誤", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    b.s.fail = [undefined, new Error(LOCK)];
    let settled = false;
    const p = flushUntilClean(() => b.h).finally(() => (settled = true));
    p.catch(() => undefined);
    await tick();
    b.autosave(); // 又打一行，500ms 後自動存檔排進第二筆
    b.releaseOne(); // 第一筆存好
    await tick();
    expect(settled).toBe(false); // 還在等第二筆，沒有切走
    b.releaseOne(); // 第二筆遇到檔案鎖
    await expect(p).rejects.toThrow("os error 32");
  });

  it("等的時候又打了字（自動存檔還沒排）：再存一次", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const p = flushUntilClean(() => b.h);
    await tick();
    b.s.dirty = true;
    b.s.hold = false;
    b.releaseOne();
    await p;
    expect(b.s.jobs).toBe(2);
    expect(b.s.dirty).toBe(false);
  });

  it("連續輸入超過三次存檔：一直等到沒有新修改才算存好（沒有次數上限）", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.typeAfter = 5;
    await flushUntilClean(() => b.h);
    expect(b.s.jobs).toBe(6);
    expect(b.s.dirty).toBe(false);
  });

  it("第一筆就存不成功：丟出錯誤", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.fail = [new Error(LOCK)];
    await expect(flushUntilClean(() => b.h)).rejects.toThrow("os error 32");
  });

  it("沒有修改、也沒有存過：馬上好", async () => {
    const b = fakeBoard();
    await flushUntilClean(() => b.h);
    expect(b.s.jobs).toBe(0);
  });

  it("有沒存的卻排不進去（白板還沒讀好）：不空轉，直接回來", async () => {
    const b = fakeBoard();
    b.s.loaded = false;
    b.s.dirty = true;
    await flushUntilClean(() => b.h);
    expect(b.s.jobs).toBe(0);
  });

  it("等的時候換到別的白板：不替新的白板存", async () => {
    const a = fakeBoard();
    const b = fakeBoard();
    a.s.dirty = true;
    b.s.dirty = true;
    let current: BoardSaver = a.h;
    a.s.hold = true;
    const p = flushUntilClean(() => current);
    await tick();
    current = b.h;
    a.release();
    await p;
    expect(b.s.jobs).toBe(0);
  });
});

describe("serialChain：一次做一個", () => {
  it("後一個等前一個做完；前一個失敗也照樣接著做", async () => {
    const run = serialChain();
    const order: string[] = [];
    let release = () => undefined as void;
    const first = run(async () => {
      await new Promise<void>((r) => (release = r));
      order.push("first");
      throw new Error("x");
    });
    const second = run(async () => void order.push("second"));
    await tick();
    expect(order).toEqual([]);
    release();
    await expect(first).rejects.toThrow("x");
    await second;
    expect(order).toEqual(["first", "second"]);
  });
});

describe("[P2] 等白板存檔的舊切換不會打斷後來的畫面", () => {
  it("檢查者的例子：存檔停住時切到第二刷、開始 AI 家教；放行後不切到總導師", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d, shown } = deps([meta("c1")], b.h, "c1");
    let seq = 0;
    let aiBusy = false;
    const valid = () => seq === 0 && !aiBusy;
    const p = openMentorConversation(d, valid, { defer: async () => false, create: async () => undefined });
    await tick();
    seq++; // 切到第二刷
    aiBusy = true; // 開始 AI 家教
    b.release();
    await p;
    expect(shown).toEqual([]);
  });

  it("只是返回專案封面：一樣不切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d, shown } = deps([meta("c1")], b.h, "c1");
    let seq = 0;
    const p = openExistingConversation(d, "c1", () => seq === 0);
    await tick();
    seq++;
    b.release();
    await p;
    expect(shown).toEqual([]);
  });

  it("沒有換畫面：存好才切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    const { d, shown } = deps([meta("c1")], b.h, "c1");
    await openExistingConversation(d, "c1", () => true);
    expect(b.s.jobs).toBe(1);
    expect(shown).toEqual([["c1", false]]);
  });

  it("存檔失敗（版本衝突）：不切、丟出錯誤（留在白板上顯示原因）", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.fail = [new Error("這一刷在別處已經存了比較新的內容")];
    const { d, shown } = deps([meta("c1")], b.h, "c1");
    await expect(openExistingConversation(d, "c1", () => true)).rejects.toThrow("比較新的內容");
    expect(shown).toEqual([]);
  });

  it("自動存檔的第二筆還在排隊：等它存好才切；它失敗就不切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    b.s.fail = [undefined, new Error(LOCK)];
    const { d, shown } = deps([meta("c1")], b.h, "c1");
    const p = openExistingConversation(d, "c1", () => true);
    p.catch(() => undefined);
    await tick();
    b.autosave();
    b.releaseOne();
    await tick();
    expect(shown).toEqual([]);
    b.releaseOne();
    await expect(p).rejects.toThrow("os error 32");
    expect(shown).toEqual([]);
  });

  it("要開的對話已經不在清單上（排在前面的切換拿掉了）：不存、不切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    const { d, shown } = deps([], b.h);
    await openExistingConversation(d, "gone", () => true);
    expect(b.s.jobs).toBe(0);
    expect(shown).toEqual([]);
  });
});

describe("[P3] 等待切換的對話被刪掉：不切過去、不寫成上次打開的", () => {
  it("檢查者的例子：甲存檔時點乙，等的時候刪掉乙；放行後留在甲", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d, shown } = deps([meta("甲"), meta("乙")], b.h, "甲");
    const p = openExistingConversation(d, "乙", () => true);
    await tick();
    d.removing.add("乙"); // 確認刪除乙
    d.list = [meta("甲")]; // 刪好了
    b.release();
    await p;
    expect(shown).toEqual([]);
  });

  it("刪除開始了、還沒刪好（清單上還在）：一樣不切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d, shown } = deps([meta("甲"), meta("乙")], b.h, "甲");
    const p = openExistingConversation(d, "乙", () => true);
    await tick();
    d.removing.add("乙");
    b.release();
    await p;
    expect(shown).toEqual([]);
  });

  it("點總導師時上次打開的那一則在等的時候被刪掉：不切", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d, shown } = deps([meta("甲"), meta("乙")], b.h, "乙");
    const p = openMentorConversation(d, () => true, { defer: async () => false, create: async () => undefined });
    await tick();
    d.removing.add("乙");
    d.list = [meta("甲")];
    b.release();
    await p;
    expect(shown).toEqual([]);
  });

  it("剛建立的對話在等存檔時被刪掉：不切，拿掉（刪除那邊已經刪了也沒關係）", async () => {
    const { h } = fakeBoard();
    const { d, shown } = deps([], h);
    const create = vi.fn(async () => {
      d.list = [meta("new")];
      d.removing.add("new");
      return meta("new");
    });
    await openNewConversation(d, create, () => true);
    expect(shown).toEqual([]);
    expect(d.discard).toHaveBeenCalledWith("new");
  });
});

describe("[P2] 刪掉開著的對話：排在切換的佇列裡再換走，不打開還沒確定的新對話", () => {
  it("檢查者的例子：＋ 新對話停在建立後、切換前，刪掉目前的對話；新對話照常切過去、不被拿掉", async () => {
    const b = fakeBoard();
    const { d, shown } = deps([meta("甲")], b.h, "甲");
    let screen: string | null = "甲";
    let seq = 0;
    d.show = (id, created) => {
      screen = id;
      seq++;
      shown.push([id, created]);
    };
    const run = serialChain();
    const create = vi.fn(async () => {
      d.list = [meta("new"), ...d.list];
      b.s.dirty = true; // 建立的時候又打了字
      b.s.hold = true; // 那一筆存檔停住：停在建立後、切換前
      return meta("new");
    });
    const pNew = run(() => openNewConversation(d, create, () => seq === 0));
    await tick();
    expect(create).toHaveBeenCalled();
    // 刪除目前的對話甲：確認刪除、刪好、重讀清單，接著要換走
    d.removing.add("甲");
    d.list = d.list.filter((c) => c.id !== "甲");
    const pLeave = run(() =>
      leaveDeletedConversation(d, "甲", () => screen, (next) => {
        screen = next;
        seq++;
      }),
    );
    await tick();
    expect(screen).toBe("甲"); // 刪除那邊排在後面，還沒換走
    b.release();
    await Promise.all([pNew, pLeave]);
    expect(screen).toBe("new");
    expect(shown).toEqual([["new", true]]);
    expect(d.discard).not.toHaveBeenCalled();
    expect(d.list.map((c) => c.id)).toEqual(["new"]);
  });

  it("用真的清單：新對話被別的地方先打開了，原本的請求不算數也不拿掉（筆記不會存進不在清單上的資料夾）", async () => {
    const store = new MemoryStore();
    const { h } = fakeBoard();
    let screen: string | null = null;
    let seq = 0;
    let known: ConversationMeta[] = [];
    const d: MentorSwitchDeps = {
      flushBoard: () => flushUntilClean(() => h),
      reload: async () => {
        const r = await listConversations(store);
        known = r.list;
        return r;
      },
      listed: (id) => known.some((c) => c.id === id),
      discard: (id) => discardNewConversation(store, id, () => screen === id),
      show: (id) => void (screen = id),
    };
    const create = async () => {
      const c = await createConversationIfEmpty(store);
      screen = c!.id; // 別的地方（例如原本的刪除流程）先打開了它
      seq++;
      return c;
    };
    await openNewConversation(d, create, () => seq === 0);
    const { list } = await listConversations(store);
    expect(list.map((c) => c.id)).toEqual([screen]);
  });

  it("沒有排在前面的切換：換到清單上另一則（跳過正在刪的）", async () => {
    const { d } = deps([meta("丙"), meta("乙"), meta("甲")], null);
    let screen: string | null = "甲";
    d.removing.add("甲");
    d.removing.add("丙");
    await leaveDeletedConversation(d, "甲", () => screen, (n) => (screen = n));
    expect(screen).toBe("乙");
  });

  it("刪掉的那則已經不在畫面上（前面的切換換走了）：不動", async () => {
    const { d } = deps([meta("乙")], null);
    const open = vi.fn();
    await leaveDeletedConversation(d, "甲", () => "乙", open);
    expect(open).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
  });

  it("檢查者的例子：刪好之後讀不到清單（被鎖住）：照樣換走（用最近讀到的清單），再回報讀不到", async () => {
    // App 裡 listed 和 known 看的是同一份最近讀到的清單（刪好時已經拿掉刪掉的那則）
    const { d } = deps([meta("乙")], null);
    d.reload = vi.fn(async () => {
      throw new Error("讀不到總導師的對話清單（os error 32）");
    });
    let screen: string | null = "甲";
    const known = [meta("乙")];
    await expect(leaveDeletedConversation(d, "甲", () => screen, (n) => (screen = n), () => known)).rejects.toThrow("os error 32");
    expect(screen).toBe("乙"); // 停止存檔的白板不留在畫面上
  });

  it("讀不到清單、最近的清單也沒有別則：關掉總導師，再回報讀不到", async () => {
    const { d } = deps([], null);
    d.reload = vi.fn(async () => {
      throw new Error("讀不到");
    });
    let screen: string | null = "甲";
    await expect(leaveDeletedConversation(d, "甲", () => screen, (n) => (screen = n))).rejects.toThrow("讀不到");
    expect(screen).toBeNull();
  });

  it("等著讀清單的時候使用者已經換走（例如點了課程的位置）：不再換回總導師", async () => {
    const { d } = deps([meta("乙")], null);
    let screen: string | null = "甲";
    let release = () => undefined as void;
    d.reload = vi.fn(async () => {
      await new Promise<void>((r) => (release = r));
      return { list: d.list };
    });
    const open = vi.fn();
    const p = leaveDeletedConversation(d, "甲", () => screen, open);
    await tick();
    screen = null; // 換到課程
    release();
    await p;
    expect(open).not.toHaveBeenCalled();
  });

  it("刪光了：換成沒有對話", async () => {
    const { d } = deps([], null);
    let screen: string | null = "甲";
    await leaveDeletedConversation(d, "甲", () => screen, (n) => (screen = n));
    expect(screen).toBeNull();
  });
});

describe("[P2] listApplier：讀回來的清單照開始讀的順序放上去，刪掉的不再出現", () => {
  function applier() {
    const removed = new Set<string>();
    const applied: string[][] = [];
    const a = listApplier<ConversationMeta>(
      () => removed,
      (list) => void applied.push(list.map((c) => c.id)),
    );
    return { a, removed, applied };
  }

  it("檢查者的例子：刪除前開始讀的舊清單比較晚回來，已刪的對話不會又出現", async () => {
    const { a, removed, applied } = applier();
    const stale = a.start(); // 刪除前開始讀（延遲交回）
    removed.add("甲"); // 刪好了
    const fresh = a.start(); // 刪好之後重讀
    expect(a.finish(fresh, [meta("乙")]).map((c) => c.id)).toEqual(["乙"]);
    // 舊清單這時才回來：比較晚開始讀的已經放上去，不蓋掉；回傳給呼叫的也拿掉了刪掉的
    expect(a.finish(stale, [meta("甲"), meta("乙")]).map((c) => c.id)).toEqual(["乙"]);
    expect(applied).toEqual([["乙"]]);
  });

  it("舊清單比新的先回來：照樣放上去，但已刪的拿掉；新的回來再蓋掉", () => {
    const { a, removed, applied } = applier();
    const stale = a.start();
    removed.add("甲");
    const fresh = a.start();
    a.finish(stale, [meta("甲"), meta("乙")]);
    a.finish(fresh, [meta("乙"), meta("丙")]);
    expect(applied).toEqual([["乙"], ["乙", "丙"]]);
  });

  it("檢查者的例子：刪除進行中讀回來的清單把它藏起來，刪除失敗後再讀一次就放回去", () => {
    const { a, removed, applied } = applier();
    removed.add("甲"); // 確認刪除
    const during = a.start(); // 刪除進行中讀清單
    a.finish(during, [meta("甲"), meta("乙")]);
    expect(applied).toEqual([["乙"]]); // 暫時藏起來
    removed.delete("甲"); // 檔案被鎖住，刪除失敗
    const after = a.start(); // App 接著再讀一次
    a.finish(after, [meta("甲"), meta("乙")]);
    expect(applied).toEqual([["乙"], ["甲", "乙"]]);
  });

  it("比較早開始讀的晚回來：不把剛建立的對話蓋掉", () => {
    const { a, applied } = applier();
    const old = a.start(); // 建立前開始讀
    const after = a.start(); // 建立後讀到新對話
    a.finish(after, [meta("新"), meta("甲")]);
    a.finish(old, [meta("甲")]);
    expect(applied).toEqual([["新", "甲"]]);
  });
});

describe("[P3] 建立新對話時白板存不成功：不留空白對話", () => {
  it("檢查者的例子：第一次存好、等的時候又打了一行，第二次遇到檔案鎖：不建立", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.typeAfter = 1;
    b.s.fail = [undefined, new Error(LOCK)];
    const { d, shown } = deps([], b.h);
    const create = vi.fn(async () => meta("new"));
    await expect(openNewConversation(d, create, () => true)).rejects.toThrow("os error 32");
    expect(create).not.toHaveBeenCalled();
    expect(shown).toEqual([]);
  });

  it("建立之後才打的字存不成功：拿掉剛建立的對話、丟出錯誤", async () => {
    const b = fakeBoard();
    const { d, shown } = deps([], b.h);
    const create = vi.fn(async () => {
      d.list = [meta("new")];
      b.s.dirty = true; // 建立的時候又打了字
      b.s.fail = [new Error(LOCK)];
      return meta("new");
    });
    await expect(openNewConversation(d, create, () => true)).rejects.toThrow("os error 32");
    expect(d.discard).toHaveBeenCalledWith("new");
    expect(d.list).toEqual([]);
    expect(shown).toEqual([]);
  });

  it("建立之後換了畫面：拿掉剛建立的對話、不切", async () => {
    const { h } = fakeBoard();
    const { d, shown } = deps([], h);
    let seq = 0;
    const create = vi.fn(async () => {
      d.list = [meta("new")];
      seq++;
      return meta("new");
    });
    await openNewConversation(d, create, () => seq === 0);
    expect(d.discard).toHaveBeenCalledWith("new");
    expect(shown).toEqual([]);
  });

  it("一切順利：建立、存好、切過去，不拿掉", async () => {
    const { h } = fakeBoard();
    const { d, shown } = deps([], h);
    await openNewConversation(d, async () => ((d.list = [meta("new")]), meta("new")), () => true);
    expect(d.discard).not.toHaveBeenCalled();
    expect(shown).toEqual([["new", true]]);
  });

  it("等存檔時換了畫面：不建立", async () => {
    const b = fakeBoard();
    b.s.dirty = true;
    b.s.hold = true;
    const { d } = deps([], b.h);
    let seq = 0;
    const create = vi.fn(async () => meta("new"));
    const p = openNewConversation(d, create, () => seq === 0);
    await tick();
    seq++;
    b.release();
    await p;
    expect(create).not.toHaveBeenCalled();
  });

  it("清單已經有對話（create 沒有建立）：開上次的那一則", async () => {
    const { h } = fakeBoard();
    const { d, shown } = deps([meta("a"), meta("b")], h, "b");
    await openNewConversation(d, async () => undefined, () => true);
    expect(shown).toEqual([["b", false]]);
  });

  it("等著復原（defer）：不建立", async () => {
    const { h } = fakeBoard();
    const { d, shown } = deps([], h);
    const create = vi.fn(async () => meta("new"));
    await openMentorConversation(d, () => true, { defer: async () => true, create });
    expect(create).not.toHaveBeenCalled();
    expect(shown).toEqual([]);
  });

  it("用真的清單：第二次存檔失敗時，對話清單還是空的；解鎖後再點可以建立", async () => {
    const store = new MemoryStore();
    const b = fakeBoard();
    const shown: string[] = [];
    let known: ConversationMeta[] = [];
    const d: MentorSwitchDeps = {
      flushBoard: () => flushUntilClean(() => b.h),
      reload: async () => {
        const r = await listConversations(store);
        known = r.list;
        return r;
      },
      listed: (id) => known.some((c) => c.id === id),
      discard: (id) => discardNewConversation(store, id),
      show: (id) => void shown.push(id),
    };
    const create = async () => {
      const c = await createConversationIfEmpty(store);
      b.s.dirty = true;
      b.s.fail = [new Error(LOCK)];
      return c;
    };
    await expect(openNewConversation(d, create, () => true)).rejects.toThrow("os error 32");
    expect((await listConversations(store)).list).toEqual([]);
    expect(shown).toEqual([]);
    // 解除鎖定（上一筆失敗的字還沒存：這次一起存好）再點一次：建立、切過去
    await openNewConversation(d, () => createConversationIfEmpty(store), () => true);
    const { list } = await listConversations(store);
    expect(list.length).toBe(1);
    expect(shown).toEqual([list[0].id]);
  });
});
