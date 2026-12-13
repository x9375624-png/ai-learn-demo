import { useState } from "react";
import { api } from "../../api/client";
import { Box, T, Heading, Field, Button, ErrorBox } from "../../ui";
export default function AuthPage({ onUser }) {
  const [mode, setMode] = useState("login"),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [teamCode, setTeamCode] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { user } = await api(`/auth/${mode}`, {
        method: "POST",
        body: { username, password, teamCode },
      });
      setPassword("");
      setTeamCode("");
      onUser(user);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Box ui="auth-layout">
      <Box ui="auth-intro">
        <T ui="wordmark">AI-Learn</T>
        <Heading>
          把想学的内容，
          <br />
          变成自己的理解。
        </Heading>
      </Box>
      <Box ui="auth-panel">
        <Heading level={2}>
          {mode === "login" ? "进入学习工坊" : "创建学习账号"}
        </Heading>
        <Box ui="tabs">
          <Button
            variant={mode === "login" ? "selected" : "text"}
            onPress={() => {
              setMode("login");
              setError("");
            }}
          >
            登录
          </Button>
          <Button
            variant={mode === "register" ? "selected" : "text"}
            onPress={() => {
              setMode("register");
              setError("");
            }}
          >
            创建账号
          </Button>
        </Box>
        <Field
          label="用户名"
          value={username}
          onChange={setUsername}
          autoComplete="username"
          maxLength={64}
        />
        <Field
          label="密码"
          value={password}
          onChange={setPassword}
          secret
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          hint={mode === "register" ? "至少 8 位" : undefined}
        />
        {mode === "register" && (
          <Field
            label="团队口令"
            value={teamCode}
            onChange={setTeamCode}
            hint="至少 12 位；使用相同口令加入同一团队。"
            autoComplete="off"
          />
        )}
        <ErrorBox message={error} />
        <Button busy={busy} onPress={submit}>
          {mode === "login" ? "登录并进入" : "注册并进入"}
        </Button>
      </Box>
    </Box>
  );
}
