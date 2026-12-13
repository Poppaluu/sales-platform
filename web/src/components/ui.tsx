import type { ReactNode } from "react";
export function Card({
  title,
  children,
  subtitle,
}: {
  title?: string;
  children: ReactNode;
  subtitle?: string;
}) {
  return (
    <section className="card">
      {title && <h2>{title}</h2>}
      {subtitle && <p className="muted">{subtitle}</p>}
      {children}
    </section>
  );
}
export function StatCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <Card>
      <div className="muted small">{label}</div>
      <div className="stat">{value}</div>
      {detail && <div className="muted small">{detail}</div>}
    </Card>
  );
}
export function Badge({ value }: { value: string }) {
  return (
    <span className={"badge " + value.toLowerCase().replaceAll(" ", "-")}>
      {value}
    </span>
  );
}
export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
