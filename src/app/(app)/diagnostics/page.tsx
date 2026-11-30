import { redirect } from "next/navigation";
import { requireDiagnostics } from "@/lib/diagnostics/access";

// The module starts at its clients (Jason, 2026-11-30: the diagnostic
// engagement is gone; what is left is each client's tasks, bots, people
// and proposals). System admins only, on no menu, reached by address.
export default async function DiagnosticsPage() {
  await requireDiagnostics();
  redirect("/diagnostics/clients");
}
