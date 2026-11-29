"use client";

import { createContext, type ReactNode } from "react";
import type { Role } from "@/lib/types";

// Who is looking and which modules their company has, handed from the
// layout to the pages (simplification review, change 4). It fed the
// section tabs in the page header, removed 2026-11-29 (Jason: the left
// nav already lists every page); kept for anything on a page that needs
// the same two values without loading them again.
type NavInfo = { role: Role; features: readonly string[] };

const NavInfoContext = createContext<NavInfo | null>(null);

export function NavInfoProvider({ role, features, children }: NavInfo & { children: ReactNode }) {
  return <NavInfoContext.Provider value={{ role, features }}>{children}</NavInfoContext.Provider>;
}
