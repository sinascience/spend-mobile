/// <reference types="bun" />
import { describe, expect, it } from "bun:test";
import { resolveWallet, splitReply, waitsForConfirm } from "./actions";
import type { Wallet } from "@/types";

const wallet = (id: string, name: string) => ({ id, name, type: "BANK", balance: 0, account_number: null, goal_ids: [] }) as Wallet;

describe("advisor proposals", () => {
  it("reads an import block and keeps the text around it", () => {
    const out = splitReply(`I will add 2 rows.\n<import wallet="BCA">\n2026-11-02 | EXPENSE | 50000 | Makan | Nasi | goreng\n2026-11-03 | INCOME | 1000000 | Gaji |\n</import>`);
    expect(out.error).toBeNull();
    expect(out.text).toBe("I will add 2 rows.");
    expect(out.proposal).toEqual({
      kind: "import",
      wallet: "BCA",
      rows: [
        { date: "2026-11-02", type: "EXPENSE", amount: 50000, category: "Makan", description: "Nasi | goreng" },
        { date: "2026-11-03", type: "INCOME", amount: 1000000, category: "Gaji", description: "Gaji" },
      ],
    });
  });

  it("refuses a cut-off list instead of importing part of it", () => {
    const out = splitReply(`Adding.\n<import wallet="BCA">\n2026-11-02 | EXPENSE | 50000 | Makan | x\n2026-11-0`);
    expect(out).toEqual({ text: "Adding.", proposal: null, error: "advisor.action.truncated" });
  });

  it("refuses the whole list when one row is bad", () => {
    for (const row of [
      "2026-11-02 | EXPENSE | 50.000 | Makan | x",
      "2026-11-02 | EXPENSE | -5 | Makan | x",
      "2026-02-30 | EXPENSE | 5 | Makan | x",
      "2026-11-02 | TRANSFER | 5 | Makan | x",
      "2026-11-02 | EXPENSE | 5 |  | x",
    ]) {
      const out = splitReply(`<import wallet="BCA">\n2026-11-01 | EXPENSE | 5 | Makan | ok\n${row}\n</import>`);
      expect(out.proposal).toBeNull();
      expect(out.error).toBe("advisor.action.invalid");
    }
  });

  it("reads a move block and refuses moving a wallet into itself", () => {
    expect(splitReply(`Moving.\n<move from="Old" to="New"></move>`).proposal).toEqual({ kind: "move", from: "Old", to: "New" });
    expect(splitReply(`<move from="Old" to="old"/>`).error).toBe("advisor.action.invalid");
  });

  it("accepts single quotes and a code fence around the block", () => {
    const out = splitReply("Adding.\n```xml\n<import wallet='BCA'>\n2026-11-02 | EXPENSE | 5 | Makan | x\n</import>\n```");
    expect(out.text).toBe("Adding.");
    expect(out.proposal?.kind).toBe("import");
    expect(splitReply("```\n<move from='A' to='B'/>\n```").proposal).toEqual({ kind: "move", from: "A", to: "B" });
  });

  it("leaves a normal answer alone", () => {
    expect(splitReply("Spend less on coffee.")).toEqual({ text: "Spend less on coffee.", proposal: null, error: null });
  });

  it("matches exactly one wallet by name", () => {
    const list = [wallet("1", "BCA"), wallet("2", "Cash"), wallet("3", "cash ")];
    expect(resolveWallet(" bca ", list)?.id).toBe("1");
    expect(resolveWallet("Cash", list)).toBeNull();
    expect(resolveWallet("Mandiri", list)).toBeNull();
  });
});

describe("advisor changes", () => {
  const block = (...lines: string[]) => `Done soon.\n<changes>\n${lines.join("\n")}\n</changes>`;

  it("reads adds, edits and deletes, and keeps | and = inside text", () => {
    const out = splitReply(
      block(
        `{"op":"add","kind":"transaction","date":"2026-12-01","type":"EXPENSE","amount":5000,"category":"Food","description":"a | b = c","wallet":"BCA"}`,
        `{"op":"add","kind":"wallet","name":"Jago","type":"BANK","balance":0}`,
        `{"op":"add","kind":"budget","name":"Eat","limit":100000,"categories":["Food"]}`,
        `{"op":"edit","ref":"t1a2b3","amount":7000}`,
        `{"op":"delete","ref":"w9z8y7"}`,
      ),
    );
    expect(out.error).toBeNull();
    expect(out.text).toBe("Done soon.");
    const changes = out.proposal?.kind === "changes" ? out.proposal.changes : [];
    expect(changes.map((c) => `${c.op}:${c.kind}`)).toEqual([
      "add:transaction",
      "add:wallet",
      "add:budget",
      "edit:transaction",
      "delete:wallet",
    ]);
    expect((changes[0] as any).description).toBe("a | b = c");
    expect((changes[3] as any).fields).toEqual({ amount: 7000 });
  });

  it("refuses the whole block when one line is wrong", () => {
    for (const bad of [
      `{"op":"edit","ref":"t1a2b3","amount":-5}`, // negative amount
      `{"op":"edit","ref":"t1a2b3","colour":"red"}`, // unknown field
      `{"op":"edit","ref":"t1a2b3"}`, // nothing to change
      `{"op":"delete","ref":"-"}`, // a transfer has no ref
      `{"op":"delete","ref":"x1a2b3"}`, // unknown kind
      `{"op":"add","kind":"wallet","name":"Jago","type":"GOLD","balance":0}`,
      `{"op":"add","kind":"budget","name":"Eat","limit":1,"categories":[]}`,
      `not json`,
    ]) {
      const out = splitReply(block(`{"op":"delete","ref":"b1a2b3"}`, bad));
      expect(out.proposal).toBeNull();
      expect(out.error).toBe("advisor.action.invalid");
    }
  });

  it("refuses a cut-off block", () => {
    expect(splitReply(`Ok.\n<changes>\n{"op":"delete","ref":"b1a2b3"}`)).toEqual({
      text: "Ok.",
      proposal: null,
      error: "advisor.action.truncated",
    });
  });

  it("only deletes wait for Confirm", () => {
    expect(waitsForConfirm({ op: "delete", kind: "budget", ref: "b1a2b3" })).toBe(true);
    expect(waitsForConfirm({ op: "edit", kind: "budget", ref: "b1a2b3", fields: { limit: 1 } })).toBe(false);
  });
});

describe("advisor changes: kind on edit lines", () => {
  it("accepts a kind that matches the ref and refuses one that does not", () => {
    const block = (line: string) => `<changes>\n${line}\n</changes>`;
    expect(splitReply(block(`{"op":"edit","kind":"budget","ref":"b1a2b3","limit":5}`)).proposal).toEqual({
      kind: "changes",
      changes: [{ op: "edit", kind: "budget", ref: "b1a2b3", fields: { limit: 5 } }],
    });
    expect(splitReply(block(`{"op":"delete","kind":"wallet","ref":"b1a2b3"}`)).error).toBe("advisor.action.invalid");
  });
});
