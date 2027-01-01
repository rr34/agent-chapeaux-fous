const baseUrl = "http://127.0.0.1:5001/v1/clock-admin";
const photoPath = /^\/photos\/[1-9][0-9]*$/u;
const groupPhotosPath = /^\/groups\/[1-9][0-9]*\/photos$/u;
const scenePath = /^\/scenes\/[1-9][0-9]*$/u;
const collections = ["/groups", "/locations", "/photos", "/scenes"];

export function clockAdminRoute(path, method) {
  if (method === "GET" && (collections.includes(path) || photoPath.test(path) || scenePath.test(path))) return "read";
  if (method === "POST" && (path === "/groups" || path === "/locations" || groupPhotosPath.test(path))) return "write";
  if (method === "PATCH" && photoPath.test(path)) return "write";
  return null;
}

export async function callClockAdmin({ path, method, query, token, input, fetchImpl = fetch }) {
  const target = new URL(`${baseUrl}${path}`);
  if (method === "GET" && collections.includes(path)) {
    const allowed = path === "/photos" ? ["afterId", "limit", "groupId"] : ["afterId", "limit"];
    for (const key of allowed) {
      for (const value of query.getAll(key)) target.searchParams.append(key, value);
    }
  }
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (input !== undefined) headers["Content-Type"] = "application/json";
  try {
    const response = await fetchImpl(target, {
      method, headers, body: input === undefined ? undefined : JSON.stringify(input),
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json();
    if (response.status === 401) {
      return { status: 502, body: { error: "Time v3 rejected Agent’s clock management credential." } };
    }
    return { status: response.status, body, retryAfter: response.headers.get("Retry-After") };
  } catch {
    throw Object.assign(new Error("Time v3 could not respond to clock management. Try again."), { statusCode: 502 });
  }
}
