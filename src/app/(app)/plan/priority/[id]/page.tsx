import { redirectToPlanItem } from "../../redirect-to-item";

// Opens in the work drawer over /plan now: see redirect-to-item.ts.

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
};

export default async function Page({ params, searchParams }: PageProps) {
  const { id } = await params;
  return redirectToPlanItem("priority", id, (await searchParams).from);
}
