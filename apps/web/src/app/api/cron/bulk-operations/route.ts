import { idleCronRoute } from "@/server/cron-idle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = idleCronRoute("bulk-operations");
