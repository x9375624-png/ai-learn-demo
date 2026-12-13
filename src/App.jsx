import { useEffect, useMemo, useState } from "react";
import { ScrollView } from "react-native";
import { api } from "./api/client";
import { useRoute, navigate } from "./navigation";
import { useAuthSession } from "./api/useAuthSession";
import { Box, T, Button, Loading, ErrorBox } from "./ui";
import AuthPage from "./features/auth/AuthPage";
import TopicList from "./features/topics/TopicList";
import CreateTopic from "./features/topics/CreateTopic";
import TopicDetail from "./features/topics/TopicDetail";
import GenerationPage from "./features/generation/GenerationPage";
import LearningPage from "./features/learning/LearningPage";
import { createProgressQueue } from "./features/learning/progressQueue";
import { AssessmentIntro } from "./features/assessment/AssessmentIntro";
import AssessmentPage from "./features/assessment/AssessmentPage";
import ReportPage from "./features/reports/ReportPage";
import HistoryPage from "./features/reports/HistoryPage";
export default function App() {
  const { user, loading, error, refresh, onUser, logout } = useAuthSession();
  const [health, setHealth] = useState(null);
  const route = useRoute();
  const progressWriter = useMemo(
    () =>
      createProgressQueue((version, pointId) =>
        api(`/reading-progress/${version}`, {
          method: "PUT",
          body: { pointId },
        }),
      ),
    [user?.id],
  );
  useEffect(() => () => progressWriter.dispose(), [progressWriter]);
  useEffect(() => {
    api("/health")
      .then(setHealth)
      .catch(() => {});
  }, []);
  if (loading) return <Loading />;
  if (error && !user)
    return (
      <Box ui="container">
        <ErrorBox message={error} retry={refresh} />
      </Box>
    );
  if (!user) return <AuthPage onUser={onUser} />;
  const [page, id, section] = route.parts;
  let content;
  if (page === "create") content = <CreateTopic />;
  else if (page === "jobs" && id) content = <GenerationPage id={id} />;
  else if (page === "topics" && id && section === "assessment")
    content = <AssessmentIntro key={user.id + ":" + id} id={id} userId={user.id} fresh={route.params.get("new") === "1"} />;
  else if (page === "topics" && id) content = <TopicDetail id={id} />;
  else if (page === "learn" && id)
    content = (
      <LearningPage
        id={id}
        params={route.params}
        progressWriter={progressWriter}
      />
    );
  else if (page === "assessments" && id)
    content = <AssessmentPage key={user.id + ":" + id} id={id} params={route.params} userId={user.id} />;
  else if (page === "reports" && id) content = <ReportPage key={user.id + ":" + id} id={id} />;
  else if (page === "history") content = <HistoryPage />;
  else content = <TopicList params={route.params} />;
  return (
    <ScrollView
      dataSet={page === "learn" && id ? { ui: "learning-shell" } : undefined}
      contentContainerStyle={{ minHeight: "100vh" }}
    >
      <Box ui="topbar">
        <Box ui="header-inner">
          <Button variant="brand" onPress={() => navigate("/topics")}>
            AI-Learn
          </Button>
          <Box ui="header-nav">
            <Button
              variant={page === "topics" ? "nav-active" : "text"}
              onPress={() => navigate("/topics")}
            >
              学习主题
            </Button>
            <Button
              variant={page === "history" ? "nav-active" : "text"}
              onPress={() => navigate("/history")}
            >
              测评历史
            </Button>
          </Box>
          {health && (health.provider === "injected" || !health.configured) && <T ui="config-status">
            {health.provider === 'injected' ? '测试替身 / 非真实 AI' : 'AI 待配置'}
          </T>}
          <T ui="username">{user.username}</T>
          <Button variant="text" onPress={logout}>
            退出
          </Button>
        </Box>
      </Box>
      <Box ui="container">
        <ErrorBox message={error} retry={refresh}/>
        {content}
      </Box>
    </ScrollView>
  );
}
