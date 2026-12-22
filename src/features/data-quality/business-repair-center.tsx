"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCw, ShieldCheck, Wrench } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import type { UnitStatus } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  lookupRepairRooms,
  lookupRepairOrders,
  runBusinessRepair,
  type BusinessRepairInput,
  type RoomChoice,
  type OrderChoice,
  type BusinessRepairAction,
} from "./business-repair-actions";

interface Props {
  locale: Locale;
  userRole?: string;
}

const actions: {
  value: BusinessRepairAction;
  zh: string;
  fr: string;
  descriptionZh: string;
  descriptionFr: string;
}[] = [
  {
    value: "sync_daily_finance",
    zh: "同步日租账款",
    fr: "Synchroniser finance jour",
    descriptionZh: "修正选中日租订单的应收、已收和结算状态。",
    descriptionFr: "Recalcule les créances et paiements du séjour sélectionné.",
  },
  {
    value: "set_unit_status",
    zh: "手动修正房态",
    fr: "Corriger le statut",
    descriptionZh: "把房间改为可预订、待保洁、维修等状态。",
    descriptionFr: "Change le statut du logement.",
  },
  {
    value: "create_cleaning_task",
    zh: "补建清洁任务",
    fr: "Créer tâche ménage",
    descriptionZh: "退房后漏生成清洁任务时使用，并把房间改为待保洁。",
    descriptionFr: "Crée une tâche ménage manquante.",
  },
  {
    value: "undo_check_in",
    zh: "撤销误入住",
    fr: "Annuler arrivée erronée",
    descriptionZh: "客人实际没来住时，把入住中订单回退为已确认。",
    descriptionFr: "Repasse une arrivée erronée en confirmé.",
  },
];

const statuses: { value: UnitStatus; zh: string; fr: string }[] = [
  { value: "available", zh: "可预订", fr: "Disponible" },
  { value: "reserved", zh: "预订", fr: "Réservé" },
  { value: "daily_occupied", zh: "日租中", fr: "Occupé jour" },
  { value: "cleaning_pending", zh: "待保洁", fr: "Ménage" },
  { value: "maintenance", zh: "维修", fr: "Maintenance" },
  { value: "locked", zh: "锁定", fr: "Bloqué" },
];

export function BusinessRepairCenter({ locale, userRole }: Props) {
  const zh = locale === "zh";
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [unitNo, setUnitNo] = useState("");
  const [action, setAction] = useState<BusinessRepairAction>("sync_daily_finance");
  const [targetStatus, setTargetStatus] = useState<UnitStatus>("cleaning_pending");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const isAdmin = userRole === "admin";

  const selectedAction = actions.find((item) => item.value === action) ?? actions[0];

  const [rooms, setRooms] = useState<RoomChoice[]>([]);
  const [orders, setOrders] = useState<OrderChoice[]>([]);
  const [roomId, setRoomId] = useState("");
  const [orderId, setOrderId] = useState("");
  const [unresolved, setUnresolved] = useState<BusinessRepairInput | null>(null);
  const room = rooms.find((x) => x.id === roomId);
  const needOrder = action !== "set_unit_status";
  const eligible = orders.filter(
    (x) =>
      x.unit_id === roomId &&
      (action === "undo_check_in"
        ? x.status === "checked_in"
        : action === "create_cleaning_task"
          ? x.status === "checked_out"
          : true),
  );
  const booking = needOrder ? eligible.find((x) => x.id === orderId) : undefined;
  const t = (a: string, b: string) => (zh ? a : b);
  const field = "h-10 w-full min-w-0 rounded-lg border bg-background px-3 text-sm";
  const clear = () => {
    setRoomId("");
    setRooms([]);
    setOrders([]);
    setOrderId("");
    setMessage(null);
  };
  const search = () =>
    startTransition(async () => {
      clear();
      try {
        const result = await lookupRepairRooms(unitNo);
        setRooms(result);
        if (!result.length)
          setMessage({ tone: "error", text: t("没有匹配房号。", "Aucun logement trouvé.") });
      } catch {
        setMessage({
          tone: "error",
          text: t("房间读取失败，请重试。", "Lecture impossible. Réessayez."),
        });
      }
    });
  const chooseRoom = (id: string) => {
    setRoomId(id);
    setOrders([]);
    setOrderId("");
    setMessage(null);
    if (id)
      startTransition(async () => {
        try {
          setOrders(await lookupRepairOrders(id));
        } catch {
          setMessage({
            tone: "error",
            text: t("订单读取失败，请重选房间。", "Sélectionnez de nouveau le logement."),
          });
        }
      });
  };
  const submit = () => {
    if (!room || (needOrder && !booking)) return;
    const input: BusinessRepairInput = unresolved ?? {
      action,
      requestId: crypto.randomUUID(),
      unit: room,
      booking,
      targetStatus: needOrder ? undefined : targetStatus,
      note,
    };
    setMessage(null);
    startTransition(async () => {
      const result = await runBusinessRepair(input).catch(() => ({ state: "unknown" as const }));
      if (result.state === "unknown" || (unresolved && result.state === "rejected")) {
        setUnresolved(input);
        setMessage({
          tone: "error",
          text:
            t(
              "结果未知，请按原编号核对审计，勿重新办理",
              "Résultat inconnu. Vérifiez le journal avant toute nouvelle demande",
            ) +
            " · " +
            input.requestId,
        });
        return;
      }
      setUnresolved(null);
      if (result.state === "rejected") {
        clear();
        setMessage({
          tone: "error",
          text:
            result.reason === "changed"
              ? t("订单或房态已变化，请重新查询。", "Données modifiées. Actualisez.")
              : t(
                  "状态、权限或凭证冲突。请核对原单，未执行修正。",
                  "Vérifiez la pièce, le statut et les autorisations. Aucune correction.",
                ),
        });
        return;
      }
      clear();
      setNote("");
      setMessage({
        tone: "ok",
        text: t("修正完成", "Correction terminée") + " · " + input.requestId,
      });
      router.refresh();
    });
  };
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
      <div className="flex flex-wrap justify-between gap-2 text-sm font-medium">
        <h2 className="flex items-center gap-2">
          <Wrench size={16} />
          {t("业务修正中心", "Centre de correction")}
        </h2>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldCheck size={14} />
          {t("仅管理员可执行", "Admin uniquement")}
        </span>
      </div>
      <fieldset
        disabled={isPending || !isAdmin || !!unresolved}
        className="grid min-w-0 gap-3 text-sm md:grid-cols-2 xl:grid-cols-3"
      >
        <label className="min-w-0 space-y-1">
          <span>{t("房号", "Chambre")}</span>
          <div className="flex gap-2">
            <input
              className={field}
              value={unitNo}
              placeholder={t("例如 1201", "ex. 1201")}
              onChange={(e) => {
                clear();
                setUnitNo(e.target.value);
              }}
            />
            <Button variant="outline" onClick={search} disabled={!unitNo.trim()}>
              {t("查询", "Chercher")}
            </Button>
          </div>
        </label>
        <label className="min-w-0 space-y-1">
          <span>{t("楼栋与房间", "Bâtiment et logement")}</span>
          <select className={field} value={roomId} onChange={(e) => chooseRoom(e.target.value)}>
            <option value="">{t("请选择查询结果", "Choisir le logement")}</option>
            {rooms.map((x) => (
              <option key={x.id} value={x.id}>
                {x.building.display_name || x.building.code} · {x.unit_no} · {x.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span>{t("修正动作", "Action")}</span>
          <select
            className={field}
            value={action}
            onChange={(e) => {
              setOrderId("");
              setAction(e.target.value as BusinessRepairAction);
            }}
          >
            {actions.map((x) => (
              <option key={x.value} value={x.value}>
                {t(x.zh, x.fr)}
              </option>
            ))}
          </select>
        </label>
        {needOrder ? (
          <label className="min-w-0 space-y-1 md:col-span-2">
            <span>{t("指定订单", "Séjour concerné")}</span>
            <select className={field} value={orderId} onChange={(e) => setOrderId(e.target.value)}>
              <option value="">
                {room && !eligible.length
                  ? t("暂无符合条件的订单", "Aucun séjour compatible")
                  : t("请选择订单", "Choisir un séjour")}
              </option>
              {eligible.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.check_in} – {x.actual_check_out ?? x.check_out ?? "…"} · {x.status} ·{" "}
                  {x.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="min-w-0 space-y-1">
            <span>{t("目标房态", "Statut cible")}</span>
            <select
              className={field}
              value={targetStatus}
              onChange={(e) => setTargetStatus(e.target.value as UnitStatus)}
            >
              {statuses.map((x) => (
                <option key={x.value} value={x.value}>
                  {t(x.zh, x.fr)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="min-w-0 space-y-1">
          <span>{t("备注", "Note")}</span>
          <input
            className={field}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={submit}
          disabled={!isAdmin || isPending || !room || (needOrder && !booking)}
        >
          {isPending ? <RotateCw className="h-4 w-4 animate-spin" /> : <Wrench size={15} />}
          {unresolved ? t("按原编号重试", "Réessayer à l’identique") : t("执行修正", "Exécuter")}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t(selectedAction.descriptionZh, selectedAction.descriptionFr)}
        </span>
      </div>
      {message && (
        <p
          role="status"
          className={cn(
            "break-all text-sm",
            message.tone === "ok" ? "text-emerald-700" : "text-red-600",
          )}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
