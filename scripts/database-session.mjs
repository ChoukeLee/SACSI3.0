import { createInterface, emitKeypressEvents } from "node:readline";
async function loginPrompt() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("interactive_terminal_required");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const email = await new Promise((resolve) => rl.question("SACSI email: ", resolve));
  rl.close();
  process.stdout.write("Password (hidden): ");
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  const password = await new Promise((resolve, reject) => {
    let value = "";
    const finish = (error) => {
      process.stdin.off("keypress", onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      error ? reject(error) : resolve(value);
    };
    const onKey = (text, key) => {
      if (key?.ctrl && key.name === "c") return finish(new Error("login_cancelled"));
      if (key?.name === "return") return finish();
      if (key?.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
        return;
      }
      if (!key?.ctrl && !key?.meta && text && !/[\x00-\x1f\x7f]/.test(text)) value += text;
    };
    process.stdin.on("keypress", onKey);
  });
  return { email: String(email).trim(), password };
}
import { signIn, signOut } from "./lib/personal-database.mjs";

const mode = process.argv[2];
try {
  if (mode === "login") {
    const { email, password } = await loginPrompt();
    const actor = await signIn(email, password);
    console.log("本人登录及业务角色已核实", actor.role);
  } else if (mode === "logout") {
    await signOut();
    console.log("已退出本机数据库会话");
  } else throw Error();
} catch {
  console.error(
    mode === "logout"
      ? "无法确认远程会话已注销，请检查网络及本机会话。"
      : "无法建立本人会话。请核实项目、账号、业务权限及是否已有其他登录。",
  );
  process.exitCode = 1;
}
