"use strict";

// Preload only in the isolated CLI subprocess. Replace the HTTP boundary,
// including bootstrap. Any unexpected destination fails the integration test.
global.fetch = async url => {
  if (url === "https://data.iana.org/rdap/dns.json") {
    return Response.json({ services: ["uk", "com", "net", "org"].map(zone =>
      [[zone], ["https://" + zone + ".registry.example/"]]) });
  }
  const target = new URL(url);
  const name = target.pathname.split("/").pop();
  if (target.host !== name.split(".").pop() + ".registry.example") {
    process.exitCode = 2;
    throw new Error("Unexpected test request");
  }
  if (name.endsWith(".net")) return Response.json({ errorCode: 403, title: "Domain reserved" }, { status: 403 });
  if (name.endsWith(".org")) return new Response("Not found", { status: 404 });
  if (name.endsWith(".com")) return Response.json({ errorCode: 404, title: "Domain not found" }, { status: 404 });
  return Response.json({
    objectClassName: "domain", ldhName: name,
    entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "A | B\n<script>"]]] }],
  });
};
