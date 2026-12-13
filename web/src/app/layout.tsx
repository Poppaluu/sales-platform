import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Sales Data Platform",
  description: "SQL and NoSQL transaction management and replication",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
