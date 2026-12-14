"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { formatTWD, todayISO } from "@/lib/ledger/format";
import { rocYear, taxYearLabel, type TaxReport } from "@/lib/ledger/tax-report-model";

/**
 * 報稅清單的列印版（里程碑 11 PR B）：畫面上看不到，列印時只印這一份（樣式在 globals.css 的 .print-sheet）。
 * 直接放在 body 底下，列印時把 body 其他東西都藏起來；黑字白底、A4，表格不跨頁切開同一列。
 */
export function TaxPrintSheet({ report }: { report: TaxReport }) {
  // 深色模式下 html 的 style 有 color-scheme: dark（CSS 的 !important 會被編譯掉，蓋不過），列印時頁邊會變黑：列印前先改成 light，印完改回來
  useEffect(() => {
    const root = document.documentElement;
    let previous = "";
    const before = () => {
      previous = root.style.colorScheme;
      root.style.colorScheme = "light";
    };
    const after = () => {
      root.style.colorScheme = previous;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  if (typeof document === "undefined") return null;
  const { title, detail } = taxYearLabel(report.year);
  const { standard, verdict } = report;

  return createPortal(
    <div className="print-sheet" aria-hidden>
      <h1>報稅清單：{title}</h1>
      <p className="print-sub">
        {detail}・列印日期 {todayISO()}
      </p>

      <table className="print-summary">
        <tbody>
          <tr>
            <th>列舉合計（已套上限）</th>
            <td className="num">{formatTWD(report.itemized)}</td>
          </tr>
          <tr>
            <th>
              標準扣除額（{standard.married ? "有配偶" : "單身"}，{standard.rocYear} 年度金額
              {standard.announced ? "" : `；${rocYear(report.year)} 年度還沒公告`}）
            </th>
            <td className="num">{formatTWD(standard.amount)}</td>
          </tr>
          <tr>
            <th>結果</th>
            <td>{[verdict.sentence, verdict.shortfall].filter(Boolean).join("；")}</td>
          </tr>
        </tbody>
      </table>

      {report.groups.length === 0 && <p>這一年還沒有算進報稅的支出。</p>}

      {report.groups.map((group) => (
        <section key={group.kind}>
          <h2>
            {group.label}　合計 {formatTWD(group.total)}
            {group.deductible !== group.total && `，可以扣 ${formatTWD(group.deductible)}`}
          </h2>
          {group.capNotes.map((note) => (
            <p key={note} className="print-note">
              ⚠ {note}
            </p>
          ))}
          <p className="print-note">{group.reminder}</p>
          <table className="print-lines">
            <colgroup>
              <col style={{ width: "12%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "20%" }} />
              <col />
              <col style={{ width: "13%" }} />
              <col style={{ width: "8%" }} />
            </colgroup>
            <thead>
              <tr>
                <th>是誰的</th>
                <th>日期</th>
                <th>類別</th>
                <th>備註</th>
                <th className="num">金額</th>
                <th>收據</th>
              </tr>
            </thead>
            <tbody>
              {group.people.map((person) => [
                ...person.lines.map((line) => (
                  <tr key={line.entry.id}>
                    <td>{person.name}</td>
                    <td>{line.entry.entry_date}</td>
                    <td>{line.categoryName}</td>
                    <td>{line.entry.memo ?? ""}</td>
                    <td className="num">{formatTWD(Number(line.entry.amount))}</td>
                    <td>{line.hasReceipt ? "有" : ""}</td>
                  </tr>
                )),
                <tr key={`${person.personId ?? "self"}-total`} className="print-total">
                  <td colSpan={4}>
                    {person.name}小計{person.overCap && `（只能算 ${formatTWD(person.deductible)}）`}
                  </td>
                  <td className="num">{formatTWD(person.total)}</td>
                  <td />
                </tr>,
              ])}
            </tbody>
          </table>
        </section>
      ))}

      <p className="print-sub">金額與上限申報前請以國稅局當年度公告為準；國稅局查得到的扣除額資料不用附收據。</p>
    </div>,
    document.body,
  );
}
