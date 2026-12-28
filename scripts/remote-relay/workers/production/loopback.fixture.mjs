// UNIHUB との手元の通し専用。ループバックを同じ workerd 内の運用入口に渡す。
import relay from "./entry.mjs";
export { Admission, PcRoom, OwnerRoom } from "./entry.mjs";

export default {
  fetch(req, env) {
    const url = new URL(req.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port)
      return new Response(null, { status: 404 });
    return relay.fetch(new Request("https://" + env.RELAY_HOST + url.pathname + url.search, req), env);
  },
};
