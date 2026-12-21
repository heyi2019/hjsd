import { createServer } from "node:net";

/** 所有非本机模拟站的浏览器连接都由本机代理拒绝。 */
export async function denyProxy() {
  let blocked = 0;
  const server = createServer(socket => { blocked++; socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("离线代理未启动");
  return { server, port: address.port, blocked: () => blocked };
}
