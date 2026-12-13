import { useEffect, useLayoutEffect, useRef, useState } from "react";
import LearningChat from "./LearningChat";
import ColumnResizeHandle from "./ColumnResizeHandle";
import { api } from "../../api/client";
import { useResource } from "../../api/useResource";
import { navigate } from "../../navigation";
import { Box, T, Button, Pill, Resource, Heading, ErrorBox } from "../../ui";

function LearningIconButton({ icon, label, desktopOnly, ...props }) {
  return (
    <span data-ui={`learning-icon-control${desktopOnly ? " learning-desktop-control" : ""}`}>
      <Button variant="quiet learning-icon-button" aria-label={label} {...props}>
        <span data-ui={`learning-icon ${icon}`} aria-hidden="true" />
      </Button>
      <span data-ui="learning-icon-tooltip" aria-hidden="true">{label}</span>
    </span>
  );
}

function Content({ id, data, params, progressWriter }) {
  const course = data.course,
    topic = data.topic;
  const pointId =
    params.get("point") || data.readingPointId || course.points[0].id;
  const index = Math.max(
      0,
      course.points.findIndex((p) => p.id === pointId),
    ),
    point = course.points[index];
  const [saveError, setSaveError] = useState("");
  const [showPointNav, setShowPointNav] = useState(true);
  const [showChat, setShowChat] = useState(true);
  const [pointNavWidth, setPointNavWidth] = useState(null);
  const [chatWidth, setChatWidth] = useState(null);
  const knowledgePanel = useRef(null);
  useLayoutEffect(() => {
    if (knowledgePanel.current) knowledgePanel.current.scrollTop = 0;
  }, [point.id]);
  function save() {
    return progressWriter
      .save(course.id, point.id)
      .then(() => setSaveError(""))
      .catch((e) => setSaveError(e.message));
  }
  useEffect(() => {
    let alive = true;
    progressWriter
      .save(course.id, point.id)
      .then(() => {
        if (alive) setSaveError("");
      })
      .catch((e) => {
        if (alive) setSaveError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [course.id, point.id, progressWriter]);
  function select(p) {
    navigate(
      `/learn/${id}?point=${p.id}${params.get("version") ? `&version=${course.id}` : ""}`,
    );
  }
  return (
    <>
      <Box ui="learning-top">
        <Box ui="learning-leading">
          <LearningIconButton
            icon="back-icon"
            label={data.canAssess === false ? "返回主题列表" : "返回主题详情"}
            onPress={() =>
              navigate(data.canAssess === false ? "/topics" : `/topics/${id}`)
            }
          />
          <LearningIconButton
            desktopOnly
            icon="left-panel-icon"
            label={showPointNav ? "隐藏知识点目录" : "显示知识点目录"}
            aria-controls="learning-point-nav"
            aria-expanded={showPointNav}
            onPress={() => setShowPointNav((shown) => !shown)}
          />
        </Box>
        <T ui="muted small">{topic?.title || "课程快照"}</T>
        <LearningIconButton
          desktopOnly
          icon="right-panel-icon"
          label={showChat ? "隐藏 AI 答疑" : "显示 AI 答疑"}
          aria-controls="learning-chat"
          aria-expanded={showChat}
          onPress={() => setShowChat((shown) => !shown)}
        />
      </Box>
      <Box
        ui={`learning-layout${showPointNav ? "" : " without-point-nav"}${showChat ? "" : " without-learning-chat"}`}
        style={{
          "--preferred-nav-width": pointNavWidth === null ? undefined : `${pointNavWidth}px`,
          "--preferred-chat-width": chatWidth === null ? undefined : `${chatWidth}px`,
        }}
      >
        <Box ui="point-nav" nativeID="learning-point-nav">
          <T ui="heading">知识点目录</T>
          <T ui="muted small">
            {index + 1} / {course.points.length}
          </T>
          {course.points.map((p, i) => (
            <Button
              key={p.id}
              variant={p.id === point.id ? "point-active" : "point"}
              accessibilityLabel={`知识点 ${i + 1} ${p.title}`}
              onPress={() => select(p)}
            >
              {String(i + 1).padStart(2, "0")}　{p.title}
            </Button>
          ))}
          <Box ui="nav-footer">
            {data.canAssess !== false && (
              <Button variant="quiet" onPress={() => navigate("/topics/" + id + "/assessment")}>
                开始测评
              </Button>
            )}
          </Box>
        </Box>
        <ColumnResizeHandle
          side="left"
          label="调整知识点目录宽度"
          controls="learning-point-nav"
          minimum={164}
          onResize={setPointNavWidth}
        />
        <Box
          ref={knowledgePanel}
          ui="knowledge-panel"
          role="region"
          aria-label="知识点正文"
          tabIndex={0}
        >
          <Box ui="row">
            <Pill>目标：{point.targetLevel}</Pill>
          </Box>
          <Heading>{point.title}</Heading>
          <ErrorBox message={saveError} retry={save} />
          <KnowledgeSection title="概念解释">
            <T ui="prose">{point.explanation}</T>
          </KnowledgeSection>
          <KnowledgeSection title="有什么用">
            <T ui="prose">{point.usage}</T>
          </KnowledgeSection>
          <KnowledgeSection title="关键要点">
            {point.keyPoints.map((v, i) => (
              <T ui="prose" key={i}>
                {v}
              </T>
            ))}
          </KnowledgeSection>
          <KnowledgeSection title="示例">
            {point.examples.map((v, i) => (
              <T ui="code-example" key={i}>
                {v}
              </T>
            ))}
          </KnowledgeSection>
          <KnowledgeSection title="常见误区">
            {point.misconceptions.map((v, i) => (
              <T ui="prose" key={i}>
                {v}
              </T>
            ))}
          </KnowledgeSection>
          <KnowledgeSection title="检查理解的方向">
            {point.assessmentCriteria.map((v, i) => (
              <T ui="muted" key={i}>
                {v}
              </T>
            ))}
          </KnowledgeSection>
          <Box ui="knowledge-footer">
            <Button
              variant="quiet"
              disabled={index === 0}
              onPress={() => select(course.points[index - 1])}
            >
              上一个知识点
            </Button>
            {index < course.points.length - 1 && (
              <Button onPress={() => select(course.points[index + 1])}>
                下一个知识点
              </Button>
            )}
          </Box>
        </Box>
        <ColumnResizeHandle
          side="right"
          label="调整 AI 答疑栏宽度"
          controls="learning-chat"
          minimum={250}
          onResize={setChatWidth}
        />
        <LearningChat
          topicId={id}
          versionId={course.id}
          point={point}
          sidebarVisible={showChat}
        />
      </Box>
    </>
  );
}
export function KnowledgeSection({ title, children }) {
  return (
    <Box ui="knowledge-section">
      <Heading level={2}>{title}</Heading>
      {children}
    </Box>
  );
}
export default function LearningPage({ id, params, progressWriter }) {
  const version = params.get("version");
  const resource = useResource(
    version ? `/topics/${id}/versions/${version}` : `/topics/${id}`,
  );
  return (
    <Resource resource={resource}>
      {(data) =>
        data.course ? (
          <Content
            key={data.course.id}
            id={id}
            data={data}
            params={params}
            progressWriter={progressWriter}
          />
        ) : (
          <T>课程尚未完成。</T>
        )
      }
    </Resource>
  );
}
