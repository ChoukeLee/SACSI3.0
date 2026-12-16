// This entire URL namespace is retired, including every credential and old client version.
// Never parse a submitted body or forward a token to Supabase here.
function retired() {
  return Response.json(
    { code: "operator_retired" },
    { status: 410, headers: { "Cache-Control": "private, no-store" } },
  );
}
export {
  retired as GET,
  retired as POST,
  retired as PUT,
  retired as PATCH,
  retired as DELETE,
  retired as OPTIONS,
  retired as HEAD,
};
