import { CallSessionProvider } from "@/components/call-session-provider";
import { Sidebar } from "@/components/sidebar";

export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <CallSessionProvider>
      <div className="app-shell">
        <Sidebar />
        <main className="main-content">{children}</main>
      </div>
    </CallSessionProvider>
  );
}
