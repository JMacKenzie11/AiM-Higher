"use client";

import type { ReactNode } from "react";
import { signOutAction } from "@/lib/auth/actions";
import { forgetReminderDevice } from "./reminders-client";

// Sign out, after taking this device's reminders off the person
// (reminders-client.ts), so a shared device stops getting them.
export function SignOutForm({ children }: { children: ReactNode }) {
  return (
    <form
      action={async () => {
        await forgetReminderDevice();
        await signOutAction();
      }}
    >
      {children}
    </form>
  );
}
