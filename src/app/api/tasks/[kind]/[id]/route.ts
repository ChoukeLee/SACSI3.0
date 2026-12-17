import { confirmWebTask } from "@/features/business-actions/confirm-web-task";
export async function POST(
  request: Request,
  context: { params: Promise<{ kind: string; id: string }> },
) {
  const { kind, id } = await context.params;
  return confirmWebTask(request, kind, id);
}
