import { memo, useCallback, useId, useState } from "react";
import { message } from "antd";

import { copyToClipboard } from "../../utils/copy";
import type { ToolCallRecord, ToolCallStatus } from "../../types/conversation";
import styles from "./index.module.less";

const STATUS_LABEL: Record<ToolCallStatus, string> = {
  running: "执行中",
  success: "已完成",
  error: "失败",
  unknown: "调用结果未知",
};

async function copyText(text: string): Promise<void> {
  try {
    await copyToClipboard(text);
    message.success("复制成功");
  } catch {
    message.error("复制失败");
  }
}

function CopyIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
    </svg>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className={expanded ? `${styles.chevron} ${styles["chevron--expanded"]}` : styles.chevron}
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9"></polyline>
    </svg>
  );
}

interface ToolCardProps {
  call: ToolCallRecord;
}

const ToolCard = memo(({ call }: ToolCardProps) => {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();

  const toggle = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleCopyArgs = useCallback(() => {
    const args = call.args;
    if (args === null || args === undefined) return;
    void copyText(JSON.stringify(args, null, 2));
  }, [call.args]);

  const handleCopyResult = useCallback(() => {
    if (call.result) void copyText(call.result);
  }, [call.result]);

  const handleCopyError = useCallback(() => {
    if (call.error) void copyText(call.error);
  }, [call.error]);

  return (
    <div className={styles.card} data-tool-call-id={call.id} data-status={call.status}>
      <button
        type="button"
        className={styles.header}
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={toggle}
      >
        <span className={styles["status-dot"]} aria-hidden="true" />
        <span className={styles.tool}>{call.tool}</span>
        <span className={styles.label}>{STATUS_LABEL[call.status]}</span>
        {call.message ? <span className={styles.message}>{call.message}</span> : null}
        <ChevronIcon expanded={expanded} />
      </button>

      {expanded ? (
        <div id={detailId} className={styles.detail}>
          <div className={styles.block}>
            <div className={styles["block-header"]}>
              <span className={styles["block-label"]}>入参</span>
              {call.args === null || call.args === undefined ? null : (
                <button
                  type="button"
                  className={styles["copy-button"]}
                  aria-label="复制入参"
                  onClick={handleCopyArgs}
                >
                  <CopyIcon />
                </button>
              )}
            </div>
            {call.args === null || call.args === undefined ? (
              <span className={styles.empty}>入参无法解析</span>
            ) : (
              <pre className={styles.code}>{JSON.stringify(call.args, null, 2)}</pre>
            )}
          </div>
          {call.result ? (
            <div className={styles.block}>
              <div className={styles["block-header"]}>
                <span className={styles["block-label"]}>结果</span>
                <button
                  type="button"
                  className={styles["copy-button"]}
                  aria-label="复制结果"
                  onClick={handleCopyResult}
                >
                  <CopyIcon />
                </button>
              </div>
              <pre className={styles.code}>{call.result}</pre>
            </div>
          ) : null}
          {call.error ? (
            <div className={styles.block}>
              <div className={styles["block-header"]}>
                <span className={styles["block-label"]}>错误</span>
                <button
                  type="button"
                  className={styles["copy-button"]}
                  aria-label="复制错误"
                  onClick={handleCopyError}
                >
                  <CopyIcon />
                </button>
              </div>
              <pre className={`${styles.code} ${styles["code--error"]}`}>{call.error}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

ToolCard.displayName = "ToolCard";

export default ToolCard;
