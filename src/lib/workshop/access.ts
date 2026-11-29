import { isAdminForCompany } from "@/lib/auth/permissions";
import type { Profile } from "@/lib/types";

// WHO USES SOAR-In, FOR NOW (Jason, 2026-11-29: "exclude company admins
// ... until it's working right"). A system admin, or a coach assigned to
// the company. Company admins come back by adding "company_admin" here
// and in the registry's allowedRoles. The 0332 read and write rules still
// admit a company admin; this is where the app holds them back.
export function canUseSoarIn(profile: Pick<Profile, "role" | "company_id" | "id">, companyId: string): boolean {
  if (profile.role !== "system_admin" && profile.role !== "aims_guide") return false;
  return isAdminForCompany(profile as Profile, companyId);
}
