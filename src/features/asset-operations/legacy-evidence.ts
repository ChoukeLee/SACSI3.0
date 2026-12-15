/** Historical evidence, pinned to exact SACSI imports. No authority over future uploads. */
export const verifiedImports = [
  {
    id: "sacsi-inventory-v1",
    sha256: "8e3b00f2bf83047118f3614e99cdb58b3d2d09538dcb3c602421153443e03164",
    file: "出租公寓及仓库明细.xlsx",
    scope: "SACSI",
    basis: "历史导入时已确认的原始工作簿版本",
  },
  {
    id: "sacsi-cutoff-v1",
    sha256: "e3ed7762344e6e731633bd753702308c51c6a4d24559ee520065ab947d9b16c6",
    file: "公寓、仓库租金截止日期等.xlsx",
    scope: "SACSI",
    basis: "历史导入时已确认的租金截止日期版本",
  },
] as const;

const prefix = (source: (typeof verifiedImports)[number]) =>
  `sha256:${source.sha256}|file:${source.file}|sheet:`;

export function confirmedImport(ref: string | null | undefined) {
  return verifiedImports.find((source) => ref?.startsWith(prefix(source)));
}

export function isConfirmedExcelSource(ref: string | null | undefined) {
  return confirmedImport(ref) !== undefined;
}

interface AssetCorrection {
  id: string;
  sourceKey: string;
  category: "land" | "commercial";
  label?: string;
  group?: string;
  priorLabel?: string;
  reason: string;
  description?: { from: string; to: string };
  reference?: {
    requiredSource: string;
    rent: { amountNative: number; currency: "XOF"; period: "quarter" };
  };
}
const cutoff = verifiedImports.find((source) => source.id === "sacsi-cutoff-v1")!;
const corrections: readonly AssetCorrection[] = [
  {
    id: "sacsi-land-reclassification-v1",
    sourceKey: "warehouse:guoji",
    category: "land",
    label: "国基土地",
    group: "土地",
    priorLabel: "用户于2026-11-09确认独立仓库",
    reason: "用户更正为土地",
    description: { from: "原表为国基仓库租金。", to: "国基土地租金。" },
    // B77 is quarterly. F77 did not state a monthly rent.
    reference: {
      requiredSource: prefix(cutoff) + "老仓库等|range:A77:G77",
      rent: { amountNative: 25_000_000, currency: "XOF", period: "quarter" },
    },
  },
  {
    id: "sacsi-office-classification-v1",
    sourceKey: "legacy_company:office",
    category: "commercial",
    reason: "保留既有公司资产的商业分类",
  },
];

export function legacyAssetCorrection(
  asset: { projectId: string; sourceKey?: string | null },
  sacsiId?: string,
) {
  return sacsiId && asset.projectId === sacsiId
    ? corrections.find((row) => row.sourceKey === asset.sourceKey)
    : undefined;
}

export function correctedDescription(
  asset: { projectId: string; sourceKey?: string | null },
  sacsiId: string | undefined,
  description: string,
) {
  const change = legacyAssetCorrection(asset, sacsiId)?.description;
  return change && description.startsWith(change.from)
    ? change.to + description.slice(change.from.length)
    : description;
}
