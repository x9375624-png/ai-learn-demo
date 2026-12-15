import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import { Box, T, Button, Field, Pill, Resource, PageHead } from "../../ui";
export default function TopicList({ params }) {
  const query = params.get("query") || "";
  const cursor = params.get("cursor");
  const path = "/topics?query=" + encodeURIComponent(query);
  const resource = useResource(path + "&limit=20" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), {
    poll: true,
  });
  return (
    <>
      <PageHead
        title="学习主题"
      >
        {(query || resource.data?.topics.length > 0) && <Button onPress={() => navigate("/create")}>新增主题</Button>}
      </PageHead>
      <Box ui="list-toolbar">
        <Box ui="search-control"><Field
          hideLabel
          label="搜索主题或学习对象"
          placeholder="搜索主题或学习对象"
          value={query}
          onChange={(v) => navigate(`/topics?query=${encodeURIComponent(v)}`)}
        />{query && <Button variant="search-clear" accessibilityLabel="清空搜索" onPress={() => navigate('/topics')}>×</Button>}</Box>
      </Box>
      <Resource resource={resource}>
        {({ topics, nextCursor }) =>
          !topics.length ? (
            <Box ui="empty">
              <T ui="heading">
                {cursor ? "本页已无主题" : query ? "没有相关主题" : "还没有学习主题"}
              </T>
              {cursor && <Button onPress={() => navigate(path)}>返回首页</Button>}
              {!query && !cursor && <Button
                onPress={() => navigate("/create")}
              >
                创建第一个主题
              </Button>}
            </Box>
          ) : (
            <>
              <Box ui="topic-grid">
                {topics.map((topic) => (
                  <Box ui="topic-card" key={topic.id}>
                    {topic.status !== "published" && topic.status !== "completed" && <Box ui="card-top">
                      <Pill>{topic.status === "failed" ? "生成待恢复" : "正在生成"}</Pill>
                    </Box>}
                    <T ui="card-title">{topic.title}</T>
                    <T ui="small muted">适合 {topic.audience}</T>
                    <T ui="card-description">
                      {topic.overview ||
                        "正在生成学习内容…"}
                    </T>
                    <Box ui="card-meta">
                      <T ui="small">{topic.pointCount || 0} 个知识点</T>
                      {!!topic.estimatedMinutes && (
                        <T ui="small">约 {topic.estimatedMinutes} 分钟</T>
                      )}
                    </Box>
                    <Button
                      variant="card-link"
                      accessibilityLabel={`打开主题 ${topic.title}`}
                      onPress={() =>
                        navigate(
                          topic.status === "published" ||
                            topic.status === "completed"
                            ? `/topics/${topic.id}`
                            : `/jobs/${topic.jobId}`,
                        )
                      }
                    >
                      打开主题
                    </Button>
                  </Box>
                ))}
              </Box>
              {(cursor || nextCursor) && <Box ui="list-toolbar">
                {cursor && <Button onPress={() => navigate(path)}>返回首页</Button>}
                {nextCursor && <Button onPress={() => navigate(path + "&cursor=" + nextCursor)}>下一页</Button>}
              </Box>}
            </>
          )
        }
      </Resource>
    </>
  );
}
