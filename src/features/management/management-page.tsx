import { Suspense } from "react";
import Link from "next/link";
import { redirect, unstable_rethrow } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { routeFor, type Locale } from "@/lib/i18n";
import { getProjects } from "@/app/management/management-data";
import {
  RentalFirstDashboard,
  RentalFollowupPanels,
  RentalCashPanel,
} from "./rental-first-dashboard";
import { loadRentalFollowups, loadRentalCash } from "./rental-first-data";
import { rentalBusinessDate, rentalHomePeriod, type RentalPeriod } from "./rental-period";
import styles from "./operating.module.css";
import rentalStyles from "./rental-first-dashboard.module.css";

export async function ManagementPageContent({
  locale,
  params,
}: {
  locale: Locale;
  params: { project?: string; month?: string };
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!["admin", "boss", "finance"].includes(user.role)) redirect(routeFor(locale, "/leases"));
  const zh = locale === "zh";
  let authorizedProjects: Awaited<ReturnType<typeof getProjects>>;
  try {
    authorizedProjects = await getProjects();
  } catch (error) {
    unstable_rethrow(error);
    return (
      <p role="status">
        {zh
          ? "暂时无法核实项目范围，请稍后重试。"
          : "Impossible de vérifier l’accès aux projets. Veuillez réessayer."}
      </p>
    );
  }
  const requested = typeof params.project === "string" ? params.project.toUpperCase() : undefined;
  if (
    requested === "CIMAC" ||
    authorizedProjects.some((item) => item.code === "CIMAC" && item.id.toUpperCase() === requested)
  )
    redirect(routeFor(locale, "/cimac"));
  const projects = authorizedProjects.filter((item) => item.code !== "CIMAC");
  // Month submissions use immutable IDs. Never replace an inaccessible explicit
  // project (or a repeated query parameter) with a different project's figures.
  const project =
    params.project === undefined
      ? (projects.find((item) => item.code === "SACSI") ?? projects[0])
      : projects.find((item) => item.code === requested || item.id.toUpperCase() === requested);
  if (!project)
    return (
      <p>
        {zh
          ? "当前账号未配置可访问项目，请联系管理员。"
          : "Aucun projet accessible. Contactez l’administrateur."}
      </p>
    );

  const today = rentalBusinessDate();
  const period = rentalHomePeriod(params.month, today);
  const scope = { projectId: project.id, locale };
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <div className={styles.eyebrow}>
            {zh ? "经营总览" : "Pilotage de l’activité"} · {project.code}
          </div>
          <h1>{zh ? "租赁经营" : "Activité locative"}</h1>
          <p>
            {zh
              ? "先处理租金，再看月度收支。"
              : "Suivre les loyers, puis les encaissements et dépenses du mois."}
          </p>
        </div>
      </header>
      <nav
        className={styles.context}
        aria-label={zh ? "项目范围" : "Périmètre du projet"}
        hidden={projects.length <= 1}
        style={projects.length <= 1 ? { display: "none" } : undefined}
      >
        {projects.map((item) => (
          <Link
            key={item.id}
            href={routeFor(locale, `/management?project=${item.code}`)}
            aria-current={item.id === project.id ? "page" : undefined}
          >
            {item.code}
          </Link>
        ))}
        <span>
          {zh ? "当前账号授权范围 · 本月截至今日" : "Périmètre autorisé · mois arrêté à ce jour"}
        </span>
      </nav>
      <RentalFirstDashboard {...scope} today={today} allowsSale={project.allows_sale}>
        <Suspense
          key={project.id}
          fallback={
            <RentalLoading label={zh ? "正在读取租金跟进" : "Chargement du suivi des loyers"} />
          }
        >
          <FollowupSection {...scope} viewerId={user.id} />
        </Suspense>
        <Suspense
          key={`${project.id}:${period.month}`}
          fallback={
            <RentalLoading label={zh ? "正在读取月度收支" : "Chargement des flux mensuels"} />
          }
        >
          <CashSection {...scope} today={today} period={period} />
        </Suspense>
      </RentalFirstDashboard>
    </main>
  );
}

async function FollowupSection(props: { projectId: string; locale: Locale; viewerId: string }) {
  return <RentalFollowupPanels locale={props.locale} data={await loadRentalFollowups(props)} />;
}

async function CashSection(props: {
  projectId: string;
  locale: Locale;
  today: string;
  period: RentalPeriod;
}) {
  return <RentalCashPanel {...props} cash={await loadRentalCash(props.projectId, props.period)} />;
}

function RentalLoading({ label }: { label: string }) {
  return (
    <div className={rentalStyles.priority} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {[0, 1].map((index) => (
        <div key={index} aria-hidden="true" className={rentalStyles.placeholder} />
      ))}
    </div>
  );
}
