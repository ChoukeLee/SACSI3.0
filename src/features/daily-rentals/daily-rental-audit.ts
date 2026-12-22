import type { QualityIssue, QualitySeverity, QualityCategory } from "@/features/data-quality/quality-types";
import { statusDisplayLabel } from "@/lib/display-labels";

import { businessDate } from "./receipt-analysis-query";

interface RawRow { [key: string]: unknown; }

function expectedDailyAmount(booking: RawRow): { nights: number; gross: number; discount: number; settlementAdjustment: number; final: number; effectiveCheckOut: string } {
  const checkIn = booking.check_in as string;
  const mode = (booking.checkout_mode as string | null) ?? "fixed";
  const effectiveCheckOut =
    booking.status === "checked_out" && booking.actual_check_out
      ? booking.actual_check_out as string
      : mode === "fixed" && booking.check_out
      ? booking.check_out as string
      : mode === "open" && booking.actual_check_out
        ? booking.actual_check_out as string
        : businessDate();
  const nights = Math.max(1, Math.ceil((new Date(effectiveCheckOut).getTime() - new Date(checkIn).getTime()) / (1000 * 60 * 60 * 24)));
  const gross = Number(booking.total_amount_xof ?? 0);
  const discount = Number(booking.manual_discount_amount_xof ?? 0);
  const settlementAdjustment = Number(booking.settlement_adjustment_amount_xof ?? 0);
  const final = Math.max(0, gross + settlementAdjustment - discount);
  return { nights, gross, discount, settlementAdjustment, final, effectiveCheckOut };
}

function iss(
  id: string, sev: QualitySeverity, cat: QualityCategory,
  title: string, description: string, suggestedAction: string,
  entityType: string, entityId: string | null, entityLabel: string,
  related: string[] = [], href = "",
  fixable?: boolean, repairEntityId?: string | null,
): QualityIssue {
  return { id, severity: sev, category: cat, title, description, entityType, entityId: entityId ?? null, entityLabel, relatedEntities: related, href, suggestedAction, detectedAt: businessDate(), status: "open", fixable: fixable ?? false, repairEntityId: repairEntityId ?? null };
}

export interface AuditSnapshot {
  dailyBookings: RawRow[];
  units: RawRow[];
  payments: RawRow[];
  receivables: RawRow[];
  cleaningTasks: RawRow[];
  ledgerEntries: RawRow[];
  auditLogs: RawRow[];
}

export function scanDailyRentalIssues(data: AuditSnapshot): QualityIssue[] {
  const today = businessDate();
  const issues: QualityIssue[] = [];
  const bookings = data.dailyBookings;
  const units = data.units;
  const payments = data.payments;
  const receivables = data.receivables;
  const cleaningTasks = data.cleaningTasks;
  const ledgerEntries = data.ledgerEntries;
  const auditLogs = data.auditLogs;

  const unitById = new Map<string, RawRow>();
  for (const u of units) unitById.set(u.id as string, u);

  // ═══════════════════════════════════════════════════
  // 1. Overlapping active bookings
  // ═══════════════════════════════════════════════════
  const activeStatuses = ["pending_review", "confirmed", "checked_in"];
  const activeBookingsByUnit = new Map<string, RawRow[]>();
  for (const b of bookings) {
    if (!activeStatuses.includes(b.status as string)) continue;
    const uid = b.unit_id as string;
    if (!activeBookingsByUnit.has(uid)) activeBookingsByUnit.set(uid, []);
    activeBookingsByUnit.get(uid)!.push(b);
  }
  for (const [uid, unitBookings] of activeBookingsByUnit) {
    for (let i = 0; i < unitBookings.length; i++) {
      for (let j = i + 1; j < unitBookings.length; j++) {
        const a = unitBookings[i], b = unitBookings[j];
        const aIn = a.check_in as string, aOut = (a.check_out as string) ?? aIn;
        const bIn = b.check_in as string, bOut = (b.check_out as string) ?? bIn;
        const aOutEff = (a.checkout_mode === "open" || !a.check_out) ? "9999-12-31" : aOut;
        const bOutEff = (b.checkout_mode === "open" || !b.check_out) ? "9999-12-31" : bOut;
        if (aIn < bOutEff && bIn < aOutEff) {
          const unit = unitById.get(uid);
          const label = unit ? `${unit.unit_no ?? uid.slice(0, 8)}` : uid.slice(0, 8);
          const bIdA = a.id as string, bIdB = b.id as string;
          issues.push(iss(
            `dr_overlap_${bIdA.slice(0, 8)}_${bIdB.slice(0, 8)}`, "high", "daily_rental",
            `日租订单日期重叠 ${label}`,
            `房间 ${label} 存在日期重叠的有效订单：${a.check_in}→${aOut}（${statusDisplayLabel(String(a.status), "zh")}）与 ${b.check_in}→${bOut}（${statusDisplayLabel(String(b.status), "zh")}）`,
            "需要人工核实，系统不会自动修改。",
            "daily_booking", bIdA, label, [bIdA, bIdB], `/daily-rentals`,
          ));
        }
      }
    }
  }

  // ═══════════════════════════════════════════════════
  // 2. checked_in vs unit.status
  // ═══════════════════════════════════════════════════
  const checkedInByUnit = new Map<string, RawRow[]>();
  for (const b of bookings) {
    if (b.status !== "checked_in") continue;
    const uid = b.unit_id as string;
    if (!checkedInByUnit.has(uid)) checkedInByUnit.set(uid, []);
    checkedInByUnit.get(uid)!.push(b);
  }
  for (const [uid, ciList] of checkedInByUnit) {
    const unit = unitById.get(uid);
    if (!unit) continue;
    const label = `${unit.unit_no ?? uid.slice(0, 8)}`;
    if (unit.status !== "daily_occupied") {
      const bId = ciList[0].id as string;
      if (ciList.length === 1) {
        issues.push(iss(
          `dr_ci_not_occupied_${bId.slice(0, 8)}`, "high", "daily_rental",
          `已入住订单与房态不一致 ${label}`,
          `房间 ${label} 存在已入住订单，但房态为${statusDisplayLabel(String(unit.status), "zh")}`,
          "将房态修正为日租中。",
          "unit", uid, label, [bId], `/units/${uid}`,
          true, uid,
        ));
      } else {
        issues.push(iss(
          `dr_ci_multi_occupied_${uid.slice(0, 8)}`, "high", "daily_rental",
          `同一房间存在多笔入住订单 ${label}`,
          `房间 ${label} 存在 ${ciList.length} 笔已入住订单，当前房态为${statusDisplayLabel(String(unit.status), "zh")}`,
          "需要人工核实，系统不会自动修改。",
          "unit", uid, label, ciList.map(b => b.id as string), `/units/${uid}`,
        ));
      }
    }
  }
  for (const u of units) {
    if (u.status !== "daily_occupied") continue;
    const uid = u.id as string;
    if (!checkedInByUnit.has(uid) || checkedInByUnit.get(uid)!.length === 0) {
      issues.push(iss(
        `dr_occupied_no_ci_${uid.slice(0, 8)}`, "high", "daily_rental",
        `房态为日租中但没有入住订单 ${u.unit_no ?? uid.slice(0, 8)}`,
        `房间 ${u.unit_no ?? uid} 当前为日租中，但没有已入住订单`,
        "需要人工核实。",
        "unit", uid, u.unit_no as string ?? uid, [], `/units/${uid}`,
      ));
    }
  }

  // ═══════════════════════════════════════════════════
  // 3. cleaning_task vs unit.status
  // ═══════════════════════════════════════════════════
  const openCleaningByUnit = new Map<string, RawRow[]>();
  for (const ct of cleaningTasks) {
    if (ct.is_completed) continue;
    const uid = ct.unit_id as string;
    if (!openCleaningByUnit.has(uid)) openCleaningByUnit.set(uid, []);
    openCleaningByUnit.get(uid)!.push(ct);
  }
  for (const [uid, tasks] of openCleaningByUnit) {
    const unit = unitById.get(uid);
    if (!unit) continue;
    const label = `${unit.unit_no ?? uid.slice(0, 8)}`;
    if (unit.status !== "cleaning_pending") {
      const hasFutureBooking = bookings.some(b =>
        b.unit_id === uid && (b.status === "confirmed" || b.status === "pending_review") &&
        (b.check_in as string) >= today
      );
      if (!hasFutureBooking) {
        issues.push(iss(
          `dr_clean_not_status_${uid.slice(0, 8)}`, "medium", "daily_rental",
          `待办保洁与房态不一致 ${label}`,
          `房间 ${label} 存在 ${tasks.length} 项未完成保洁任务，但房态为${statusDisplayLabel(String(unit.status), "zh")}`,
          "将房态修正为待保洁。",
          "unit", uid, label, tasks.map(t => t.id as string), `/units/${uid}`,
          true, uid,
        ));
      }
    }
  }
  for (const u of units) {
    if (u.status !== "cleaning_pending") continue;
    const uid = u.id as string;
    if (!openCleaningByUnit.has(uid) || openCleaningByUnit.get(uid)!.length === 0) {
      issues.push(iss(
        `dr_clean_status_no_task_${uid.slice(0, 8)}`, "medium", "daily_rental",
        `房态为待保洁但没有保洁任务 ${u.unit_no ?? uid.slice(0, 8)}`,
        `房间 ${u.unit_no ?? uid} 当前为待保洁，但没有未完成的保洁任务`,
        "将房态修正为空闲。",
        "unit", uid, u.unit_no as string ?? uid, [], `/units/${uid}`,
        true, uid,
      ));
    }
  }

  // ═══════════════════════════════════════════════════
  // 4. Financial inconsistencies
  // ═══════════════════════════════════════════════════

  // 4a. prepaid vs payments
  for (const b of bookings) {
    if (b.status === "cancelled") continue;
    const bId = b.id as string;
    const bPayments = payments.filter(p => (p.source_id as string) === bId && (p.source_type as string) === "daily_booking");
    const paymentSum = bPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const bookingPrepaid = Number(b.prepaid_amount_xof) || 0;
    if (Math.abs(bookingPrepaid - paymentSum) > 1) {
      const unit = unitById.get(b.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_prepaid_${bId.slice(0, 8)}`, "high", "finance",
        `订单预付金额不一致 ${label}`,
        `订单 ${bId.slice(0, 8)} 记录的预付金额为 ${bookingPrepaid}，关联收款合计为 ${paymentSum}`,
        "重新同步订单财务数据。",
        "daily_booking", bId, label, [bId], `/daily-rentals`,
        true, bId,
      ));
    }
  }

  // 4a-2. booking final amount vs booking total amount
  for (const b of bookings) {
    if (b.status === "cancelled") continue;
    const bId = b.id as string;
    const expected = expectedDailyAmount(b);
    const storedFinal = Number(b.final_amount_xof ?? b.total_amount_xof) || 0;
    if (Math.abs(storedFinal - expected.final) > 1) {
      const unit = unitById.get(b.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_amount_${bId.slice(0, 8)}`, "high", "finance",
        `订单最终应收不同步 ${label}`,
        `房间 ${label} 订单总额 ${expected.gross}，约定结算调整 ${expected.settlementAdjustment}，折扣 ${expected.discount}，最终应收应为 ${expected.final}，订单记录为 ${storedFinal}`,
        "修复：按订单总额、约定结算调整和折扣重新同步最终应收与应收账款。",
        "daily_booking", bId, label, [bId], `/daily-rentals`,
        true, bId,
      ));
    }
  }

  // 4b. receivable.paid vs payments
  const paymentsBySource = new Map<string, RawRow[]>();
  for (const p of payments) {
    if (p.source_type !== "daily_booking") continue;
    const sid = p.source_id as string;
    if (!paymentsBySource.has(sid)) paymentsBySource.set(sid, []);
    paymentsBySource.get(sid)!.push(p);
  }
  for (const r of receivables) {
    const rId = r.id as string;
    if ((r.source_type as string) !== "daily_booking") continue;
    const srcId = r.source_id as string;
    const srcPayments = paymentsBySource.get(srcId) ?? [];
    const paymentSum = srcPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const recPaid = Number(r.paid_amount_xof) || 0;
    // XOF is stored as integers: even a one-franc mismatch must be reviewed.
    if (recPaid !== paymentSum) {
      const unit = unitById.get(r.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_rec_paid_${rId.slice(0, 8)}`, "high", "finance",
        `应收已收金额不一致 ${label}`,
        `应收 ${rId.slice(0, 8)} 记录的已收金额为 ${recPaid}，关联收款合计为 ${paymentSum}`,
        "重新同步订单财务数据。",
        "receivable", rId, label, [srcId], "/finance",
        true, srcId,
      ));
    }
  }

  // 4c. receivable.amount vs booking.final
  const bookingById = new Map<string, RawRow>();
  for (const b of bookings) bookingById.set(b.id as string, b);
  for (const r of receivables) {
    if ((r.source_type as string) !== "daily_booking") continue;
    const srcId = r.source_id as string;
    const booking = bookingById.get(srcId);
    if (!booking) continue;
    const recAmount = Number(r.amount_xof) || 0;
    const bkFinal = Number(booking.final_amount_xof ?? booking.total_amount_xof) || 0;
    if (Math.abs(recAmount - bkFinal) > 1) {
      const unit = unitById.get(booking.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_rec_amt_${String(r.id).slice(0, 40)}`, "high", "finance",
        `应收金额与订单不一致 ${label}`,
        `应收金额为 ${recAmount}，订单最终金额为 ${bkFinal}`,
        "重新同步订单财务数据。",
        "receivable", r.id as string, label, [srcId], "/finance",
        true, srcId,
      ));
    }
  }

  // 4d. billing_status
  for (const b of bookings) {
    const bId = b.id as string;
    const paid = Number(b.prepaid_amount_xof) || 0;
    const final = Number(b.final_amount_xof ?? b.total_amount_xof) || 0;
    const status = b.status as string;
    let expected: string;
    if (paid >= final) {
      expected = status === "checked_out" ? "settled" : "prepaid";
    } else {
      expected = paid > 0 ? "partially_paid" : "need_top_up";
    }
    if ((b.billing_status as string) !== expected) {
      const unit = unitById.get(b.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_billing_${bId.slice(0, 8)}`, "medium", "finance",
        `订单计费状态不一致 ${label}`,
        `当前计费状态为${statusDisplayLabel(String(b.billing_status), "zh")}，应为${statusDisplayLabel(expected, "zh")}`,
        "重新同步订单财务数据。",
        "daily_booking", bId, label, [bId], `/daily-rentals`,
        true, bId,
      ));
    }
  }

  // 4e. Payment without ledger
  for (const p of payments) {
    if ((p.source_type as string) !== "daily_booking") continue;
    const pId = p.id as string;
    const hasLedger = ledgerEntries.some(e => (e.payment_id as string) === pId);
    if (!hasLedger) {
      const unit = unitById.get(p.unit_id as string);
      const label = unit ? `${unit.unit_no ?? "?"}` : "?";
      issues.push(iss(
        `dr_fin_no_ledger_${pId.slice(0, 8)}`, "high", "finance",
        `收款缺少财务流水 ${label}`,
        `收款 ${pId.slice(0, 8)} 金额 ${p.amount}，但没有关联财务流水`,
        "需要人工核实，系统不会自动修改。",
        "payment", pId, label, [p.source_id as string], "/finance",
      ));
    }
  }

  // 4f. Orphan ledger entries
  const paymentIds = new Set(payments.map(p => p.id as string));
  for (const e of ledgerEntries) {
    const ePid = e.payment_id as string | null;
    if (!ePid) continue;
    if (!paymentIds.has(ePid)) {
      issues.push(iss(
        `dr_fin_orphan_ledger_${String(e.id).slice(0, 40)}`, "medium", "finance",
        `财务流水关联的收款不存在`,
        `财务流水关联了一笔已不存在的收款 ${ePid.slice(0, 8)}`,
        "需要人工核实，系统不会自动修改。",
        "ledger_entry", e.id as string, ePid.slice(0, 8), [], "/finance",
      ));
    }
  }

  // ═══════════════════════════════════════════════════
  // 5. Backfill anomalies
  // ═══════════════════════════════════════════════════
  for (const b of bookings) {
    const bId = b.id as string;
    const notes = (b.notes as string) ?? "";
    if (!notes.startsWith("[历史补录]")) continue;
    const unit = unitById.get(b.unit_id as string);
    const label = unit ? `${unit.unit_no ?? "?"}` : "?";

    // A historical arrival may still be occupied with a future planned departure.
    // Ended backfills may depart today; the database uses the same boundary.
    if (b.status !== "checked_in" && (b.check_out as string) > today) {
      issues.push(iss(
        `dr_bf_future_${bId.slice(0, 8)}`, "medium", "daily_rental",
        `历史补录订单日期在未来 ${label}`,
        `历史补录订单 ${bId.slice(0, 8)} 的退房日期为 ${b.check_out}，应为过去日期`,
        "需要人工核实。",
        "daily_booking", bId, label, [bId], `/daily-rentals`,
      ));
    }

    // 5b. Missing audit log
    const hasAudit = auditLogs.some(
      l => (l.entity_id as string) === bId && (l.action as string) === "daily_booking_backfill"
    );
    if (!hasAudit) {
      issues.push(iss(
        `dr_bf_no_audit_${bId.slice(0, 8)}`, "low", "daily_rental",
        `历史补录缺少操作日志 ${label}`,
        `历史补录订单 ${bId.slice(0, 8)} 没有对应的操作日志`,
        "补充操作日志。",
        "daily_booking", bId, label, [bId], `/daily-rentals`,
        true, bId,
      ));
    }

    // 5c. Unit status affected
    if (unit && (unit.status as string) === "reserved") {
      issues.push(iss(
        `dr_bf_unit_status_${bId.slice(0, 8)}`, "medium", "daily_rental",
        `历史补录影响当前房态 ${label}`,
        `历史补录订单 ${bId.slice(0, 8)} 导致当前房态为已预订`,
        "修正当前房态。",
        "unit", unit.id as string, label, [bId], `/units/${unit.id}`,
        true, unit.id as string,
      ));
    }
  }

  return issues;
}

export type { RepairResult } from "./daily-rental-repair";
