import { requireProfile } from "@/lib/auth/current-user";
import { getUserStrengths } from "@/lib/strengths/user-strengths";
import { StrengthsEditor } from "@/components/strengths/StrengthsEditor";
import { PageShell } from "@/components/ui/PageShell";
import { AvatarUpload } from "./AvatarUpload";
import { ProfileDetailsForm } from "./ProfileDetailsForm";
import { ChangePasswordForm } from "./ChangePasswordForm";
import styles from "./profile.module.css";
import { ConnectedAssistants } from "./ConnectedAssistants";
import { HowToConnectButton } from "@/components/ai-apps/ConnectAiAppsDrawer";
import { listMyAssistantsAction } from "@/lib/mcp/grants";
import { currentHelpViewer, helpFeaturesFor } from "@/lib/help/loader";
import { InstallCard } from "@/components/pwa/InstallCard";
import { RemindersCard } from "@/components/pwa/RemindersCard";
import { vapidConfig } from "@/lib/push/send";
import { getInstanceBrand } from "@/lib/brand/instance-brand";
import { appIdentity } from "@/lib/pwa/manifest";

export const metadata = { title: "My profile" };

// /profile — self-serve edit for the signed-in user.
// Name + position live on public.profiles; password change goes
// through Supabase auth.updateUser({ password }).

export default async function ProfilePage() {
  const session = await requireProfile();
  const strengths = await getUserStrengths(session.profile.id);

  const [assistants, viewer, brand] = await Promise.all([listMyAssistantsAction(), currentHelpViewer(), getInstanceBrand()]);
  const app = appIdentity(brand);
  // Shown where this person's role can use AI apps here, on or off for
  // their company: switched off, How to connect says so and who to ask.
  const helpFeatures = helpFeaturesFor(session.profile.role, viewer);
  const assistantsVisible = helpFeatures.has("outside_assistants") || helpFeatures.has("ai_apps_off");

  return (
    <PageShell
      eyebrow="You"
      title="My profile"
      subtitle="Keep your name, position, and password up to date. Only you can edit this page."
    >
      {/* Shows itself only where the app can be installed and is not
          already, and until dismissed (components/pwa/InstallCard). */}
      <InstallCard appName={app.name} iconSrc={`${app.iconBase}-192.png`} />
      {/* Push reminders for this device (lib/push). Hidden until the
          server has its keys. */}
      <RemindersCard appName={app.name} publicKey={vapidConfig()?.publicKey ?? null} />

      <section className={styles.card} aria-labelledby="photo">
        <h2 id="photo" className={styles.h2}>
          Photo
        </h2>
        <p className={styles.subtitleInline}>
          Shown next to your name in the sidebar and on your profile.
          Drag and zoom to position; the visible circle is what saves.
        </p>
        <AvatarUpload
          currentUrl={session.profile.avatar_url}
          fullName={session.profile.full_name}
        />
      </section>

      <section className={styles.card} aria-labelledby="details">
        <h2 id="details" className={styles.h2}>
          Details
        </h2>
        <p className={styles.email}>Signed in as {session.email}</p>
        <p className={styles.subtitleInline}>
          To change the email you sign in with, ask an admin at your company.
        </p>
        <ProfileDetailsForm
          id={session.profile.id}
          fullName={session.profile.full_name}
          position={session.profile.position ?? ""}
          role={session.profile.role}
        />
      </section>

      <section className={styles.card} aria-labelledby="strengths">
        <h2 id="strengths" className={styles.h2}>
          Strengths & superpowers
        </h2>
        <p className={styles.subtitleInline}>
          A few words about what you&rsquo;re strong at, and what people say
          you&rsquo;re uniquely good at. Your coach uses these to tailor the
          conversation.
        </p>
        <StrengthsEditor userId={session.profile.id} initial={strengths} heading="" />
      </section>

      {/* Connected assistants (Phase 4): shown where this person could
          use outside assistants, or when they already have one
          connected, so a connection is never hidden from the person
          who can revoke it. */}
      {assistantsVisible || assistants.length > 0 ? (
        <section className={styles.card} aria-labelledby="assistants">
          <h2 id="assistants" className={styles.h2}>
            Your connected AI apps
          </h2>
          <p className={styles.subtitleInline}>
            AI apps, such as Claude and ChatGPT, that you&apos;ve allowed to act as you in AiMS HQ.
            Disconnect one and it stops reaching AiMS at once.
          </p>
          <ConnectedAssistants initial={assistants} />
          {assistantsVisible ? (
            <div className={styles.assistantActions}>
              <HowToConnectButton />
            </div>
          ) : null}
        </section>
      ) : null}

      <section className={styles.card} aria-labelledby="password">
        <h2 id="password" className={styles.h2}>
          Change password
        </h2>
        <p className={styles.subtitleInline}>
          At least 8 characters. You&rsquo;ll stay signed in on this device.
        </p>
        <ChangePasswordForm />
      </section>
    </PageShell>
  );
}
