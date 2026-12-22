import type { Locale } from "@/lib/i18n";
import type { DailyLodgingBusinessType } from "./daily-rental-policy";

export function addDays(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function getLodgingBusinessTypeLabel(
  type: DailyLodgingBusinessType,
  locale: Locale,
): string {
  const labels: Record<DailyLodgingBusinessType, Record<Locale, string>> = {
    upcoming_unpaid: { zh: "预订未入住未付款", fr: "Reservation non payee" },
    upcoming_paid: { zh: "预订未入住已付款", fr: "Reservation payee" },
    fixed_checkout_unpaid: { zh: "固定离店未付款", fr: "Depart fixe non paye" },
    fixed_checkout_paid: { zh: "固定离店已付款", fr: "Depart fixe paye" },
    open_checkout_unpaid: { zh: "未固定离店未付款", fr: "Depart ouvert non paye" },
    open_checkout_paid: { zh: "未固定离店已付款", fr: "Depart ouvert paye" },
    checked_out_unpaid: { zh: "已离店未付款", fr: "Depart effectue non paye" },
    checked_out_paid: { zh: "已离店已付款", fr: "Depart effectue paye" },
    cancelled: { zh: "已取消", fr: "Annule" },
  };

  return labels[type][locale];
}

export function getLodgingBusinessTypeClass(type: DailyLodgingBusinessType): string {
  if (
    type === "upcoming_paid" ||
    type === "fixed_checkout_paid" ||
    type === "open_checkout_paid" ||
    type === "checked_out_paid"
  ) {
    return "border-accentGreen-200 bg-accentGreen-50 text-accentGreen-700";
  }
  if (type === "checked_out_unpaid") {
    return "border-accentRed-200 bg-accentRed-50 text-accentRed-700";
  }
  if (type === "cancelled") {
    return "border-border bg-muted text-muted-foreground";
  }
  return "border-accentAmber-200 bg-accentAmber-50 text-accentAmber-700";
}

export function formatDailyRentalError(message: string | null | undefined, locale: Locale): string {
  const fallback =
    locale === "zh" ? "操作失败，请稍后重试。" : "Operation impossible. Veuillez reessayer.";
  if (!message) return fallback;

  if (message.startsWith("doubleBooked:")) {
    const detail = message.replace("doubleBooked:", "").trim();
    return locale === "zh"
      ? `该房间所选日期已被占用：${detail}`
      : `Cette chambre est deja occupee sur cette periode : ${detail}`;
  }

  const errors: Record<string, Record<Locale, string>> = {
    dailyTargetChanged: {
      zh: "订单或任务已变化，请重新选择后核对。",
      fr: "Le séjour ou la tâche a changé. Sélectionnez à nouveau.",
    },
    invalidPaymentAmount: {
      zh: "请输入正整数金额，单位为 XOF。",
      fr: "Saisissez un montant entier positif en XOF.",
    },
    paymentExceedsOutstanding: {
      zh: "收款金额超过订单未收余额，请刷新核对。",
      fr: "Le montant dépasse le solde. Actualisez et vérifiez la réservation.",
    },
    dailySessionChanged: {
      zh: "账号已变更，请刷新页面后核对原订单。",
      fr: "Compte modifié. Actualisez la page et vérifiez le séjour.",
    },
    dailyPaymentStorageUnavailable: {
      zh: "无法安全保存或读取请求号，已暂停收款。请使用原浏览器核对记录，勿清理缓存。",
      fr: "Stockage de la demande indisponible. Vérifiez le paiement dans le navigateur initial sans effacer les données.",
    },
    dailyPaymentUnknown: {
      zh: "收款结果待核。请联网后按原号核实，勿重新登记。",
      fr: "Paiement à vérifier après reconnexion. Ne créez pas de nouveau paiement.",
    },
    dailyPaymentBusy: {
      zh: "该订单正在办理收款，请稍后刷新核对。",
      fr: "Encaissement en cours. Actualisez dans un instant.",
    },
    dailyPaymentRefresh: {
      zh: "该收款的核实状态有变，请刷新后查阅收款记录。",
      fr: "État modifié. Actualisez et consultez les paiements.",
    },
    dailyPaymentRetryOriginal: {
      zh: "尚未查到原收款。请核对后以原金额、原日期重试，将沿用原请求号。",
      fr: "Paiement introuvable. Après vérification, réessayez avec le montant et la date d’origine. Le même identifiant sera conservé.",
    },
    dailyPaymentRecovered: {
      zh: "已查到上笔收款。本次不同的金额或日期未提交，请点击「按原号核实收款」。",
      fr: "Paiement initial retrouvé. Aucun autre paiement enregistré. Choisissez « Vérifier le paiement initial ».",
    },
    checkInRequired: {
      zh: "请选择入住日期。",
      fr: "Veuillez choisir une date d'arrivee.",
    },
    checkOutRequired: {
      zh: "请选择离店日期。",
      fr: "Veuillez choisir une date de depart.",
    },
    invalidDateRange: {
      zh: "离店日期必须晚于入住日期。",
      fr: "La date de depart doit etre apres la date d'arrivee.",
    },
    checkoutDateMustBeTodayOrLater: {
      zh: "入住中的订单不能把计划退房日改到今天之前；如客人已离店，请办理退房或使用退房纠错。",
      fr: "Un séjour en cours ne peut pas être déplacé avant aujourd'hui. Enregistrez le départ réel ou utilisez la correction de départ.",
    },
    checkoutDateCreatesOverpayment: {
      zh: "修改后应收会低于已登记收款，请先核对实际退款或结算方式。",
      fr: "Le nouveau montant serait inférieur aux paiements enregistrés. Vérifiez le remboursement ou le règlement avant de modifier.",
    },
    doubleBooked: {
      zh: "该房间在所选日期已被其他订单占用。",
      fr: "Cette chambre est déjà réservée sur les dates choisies.",
    },
    checkoutDateUnchanged: {
      zh: "新退房日期与当前日期相同。",
      fr: "La nouvelle date est identique à la date actuelle.",
    },
    bookingCannotChangeCheckoutDate: {
      zh: "只有待入住或入住中的订单可以修改计划退房日期。",
      fr: "Seuls les séjours confirmés ou en cours peuvent modifier la date de départ prévue.",
    },
    bookingAlreadyCheckedOut: {
      zh: "该订单已退房，请使用已退房订单的纠错流程。",
      fr: "Ce séjour est déjà clôturé. Utilisez la procédure de correction après départ.",
    },
    checkoutUnavailable: {
      zh: "暂时无法准备更正，请稍后重试。",
      fr: "La préparation de la correction est indisponible. Réessayez plus tard.",
    },
    checkoutResultUnknown: {
      zh: "尚未核实更正结果。请使用原核对单重试，不要重新提交。",
      fr: "Résultat à vérifier. Réessayez avec la même demande, sans en créer une autre.",
    },
    operationForbidden: {
      zh: "请使用有权更正此订单的管理员本人账号。",
      fr: "Utilisez le compte personnel de l’administrateur autorisé à corriger ce séjour.",
    },
    operationExpired: {
      zh: "核对单已过期或系统版本已更新，请刷新订单后重新核对。",
      fr: "Demande expirée ou version modifiée. Actualisez la réservation et vérifiez-la à nouveau.",
    },
    operationChanged: {
      zh: "订单或账务已发生变化，请刷新订单后重新核对。",
      fr: "Le séjour ou les écritures ont changé. Actualisez la réservation et vérifiez-la à nouveau.",
    },
    operationInvalidDate: {
      zh: "请填写入住后、原退房日前且不晚于今天的实际退房日期。",
      fr: "Choisissez une date après l’arrivée, antérieure au départ enregistré et au plus tard aujourd’hui.",
    },
    operationInvalidRequest: {
      zh: "请核对退房日期、更正原因与优惠金额。",
      fr: "Vérifiez la date de départ, le motif et la remise.",
    },
    operationFinanceMismatch: {
      zh: "收款、应收或账本记录不一致，请先核对财务记录。",
      fr: "Les paiements, les créances ou le journal divergent. Vérifiez les écritures.",
    },
    operationRefundReviewRequired: {
      zh: "更正后应收低于已收，请先核实实际退款。",
      fr: "Le total corrigé est inférieur aux paiements. Vérifiez le remboursement réel.",
    },
    operationAssistanceRequired: {
      zh: "该订单含特殊结算调整，请由维护者核对后处理。",
      fr: "Ce séjour comporte un règlement spécial. Demandez une vérification au responsable.",
    },
    requestIdConflict: {
      zh: "该修改请求已提交且参数不同，请刷新订单后重新操作。",
      fr: "Cette demande a déjà été utilisée avec d'autres paramètres. Actualisez le dossier.",
    },
    pastDateNotAllowed: {
      zh: "不能创建过去日期的普通预订。如需补录历史订单，请使用历史补录流程。",
      fr: "Impossible de creer une reservation normale dans le passe. Utilisez le mode de rattrapage historique.",
    },
    cleaningPending: {
      zh: "该房间仍待保洁，完成保洁后才能安排入住。",
      fr: "Cette chambre est encore en menage. Terminez le menage avant une nouvelle arrivee.",
    },
    unitMaintenance: {
      zh: "该房间处于维修状态，暂不能预订。",
      fr: "Cette chambre est en maintenance et ne peut pas etre reservee.",
    },
    unitLocked: {
      zh: "该房间已锁定，暂不能预订。",
      fr: "Cette chambre est verrouillee et ne peut pas etre reservee.",
    },
    longLeaseConflict: {
      zh: "该房间已有生效长租合同，不能创建日租预订。",
      fr: "Cette chambre a deja un bail long actif.",
    },
    saleConflict: {
      zh: "该房间已有生效出售合同，不能创建日租预订。",
      fr: "Cette chambre a deja un contrat de vente actif.",
    },
    customerBlacklisted: {
      zh: "该客户已列入黑名单，不能创建预订。",
      fr: "Ce client est sur liste noire et ne peut pas reserver.",
    },
    customerNotFound: {
      zh: "未找到该客户，请刷新后重新选择。",
      fr: "Client introuvable. Actualisez puis choisissez-le de nouveau.",
    },
    dailyBookingAgentRequired: {
      zh: "请选择已配置的日租经办人。",
      fr: "Veuillez choisir un responsable journalier configure.",
    },
    unitNotFound: {
      zh: "未找到该房间，请刷新日历后重试。",
      fr: "Chambre introuvable. Actualisez le calendrier puis reessayez.",
    },
    dailyRentalOnlyAllowedInSacsi11: {
      zh: "该房间尚未启用日租业务。",
      fr: "La location journaliere n'est pas activee pour cette chambre.",
    },
    dailyRentalNotEnabledForUnit: {
      zh: "该房间尚未启用日租业务。",
      fr: "La location journaliere n'est pas activee pour cette chambre.",
    },
    requestIdRequired: {
      zh: "订单请求无效，请关闭侧栏后重新创建。",
      fr: "La demande est invalide. Fermez le panneau puis recommencez.",
    },
    prepaymentRequired: {
      zh: "当前订单暂不能办理入住，请检查房态、保洁和订单状态。",
      fr: "Cette reservation ne peut pas encore etre enregistree ; verifiez l'etat de la chambre et du dossier.",
    },
    bookingNotPendingReview: {
      zh: "只有待确认预订可以执行确认操作。",
      fr: "Seules les reservations a valider peuvent etre confirmees.",
    },
    bookingNotConfirmed: {
      zh: "只有已确认预订可以办理入住。",
      fr: "Seules les reservations confirmees peuvent etre enregistrees en arrivee.",
    },
    bookingNotCheckedIn: {
      zh: "只有入住中的订单可以办理退房。",
      fr: "Seuls les sejours en cours peuvent etre clotures.",
    },
    dailyCancelPermissionDenied: {
      zh: "当前账号没有取消日租预订的权限。",
      fr: "Votre compte ne peut pas annuler les réservations journalières.",
    },
    bookingNotFound: {
      zh: "未找到可操作的订单，请刷新后重试。",
      fr: "Réservation introuvable ou inaccessible. Actualisez puis réessayez.",
    },
    bookingHasPayments: {
      zh: "这笔预订还有收款金额待核对，请先核对收款和退款记录再取消。",
      fr: "Des montants encaissés restent à vérifier. Vérifiez les paiements et les remboursements avant d’annuler.",
    },
    dailyCancelFailed: {
      zh: "取消预订失败，请刷新订单后重试。",
      fr: "Échec de l’annulation. Actualisez la réservation puis réessayez.",
    },
    bookingCannotBeCancelled: {
      zh: "该订单当前状态不能取消。",
      fr: "Cette reservation ne peut pas etre annulee dans son etat actuel.",
    },
    cleaningTaskNotFound: {
      zh: "未找到待保洁任务。",
      fr: "Tache de menage introuvable.",
    },
    cleaningTaskAlreadyCompleted: {
      zh: "该保洁任务已完成。",
      fr: "Cette tache de menage est deja terminee.",
    },
    actualCheckOutBeforeCheckIn: {
      zh: "实际退房日期不能早于入住日期。",
      fr: "La date de depart reelle ne peut pas etre avant l'arrivee.",
    },
    backfillMustBePastDate: {
      zh: "历史补录只能录入过去日期。",
      fr: "Le backfill est reserve aux dates passees.",
    },
    backfillMustBeCompleted: {
      zh: "历史补录只能录入已经结束的住宿记录。",
      fr: "Le backfill est reserve aux sejours deja termines.",
    },
    backfillMustBeInHouse: {
      zh: "入住日期须早于今天，计划退房日期须为今天或之后，且晚于入住日期。",
      fr: "L’arrivée doit précéder aujourd’hui ; le départ prévu doit être aujourd’hui ou plus tard, après l’arrivée.",
    },
    backfillUnitOccupied: {
      zh: "房间已有在住记录，请先核对原订单，不能重复补录。",
      fr: "La chambre a déjà un séjour en cours. Vérifiez la réservation existante.",
    },
    invalidPrice: {
      zh: "每晚价格必须大于 0。",
      fr: "Le prix par nuit doit etre superieur a 0.",
    },
    invalidPrepaid: {
      zh: "已收金额不能为负数。",
      fr: "Le montant percu ne peut pas etre negatif.",
    },
  };

  return errors[message]?.[locale] ?? message;
}
