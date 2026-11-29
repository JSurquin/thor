"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/components/locale-provider";
import {
  dockerBuildMode,
  lintDockerProject,
  type DockerLogLine,
} from "@/lib/docker-build";
import type { Exercise } from "@/lib/types";

type DockerBuildPreviewProps = {
  exercise: Exercise;
  files: Record<string, string>;
  buildToken: number;
};

export function DockerBuildPreview({
  exercise,
  files,
  buildToken,
}: DockerBuildPreviewProps) {
  const { messages } = useLocale();
  const t = messages.dockerBuild;
  const mode = dockerBuildMode(exercise);
  const report = useMemo(() => lintDockerProject(files, mode), [files, mode]);
  const [lines, setLines] = useState<DockerLogLine[]>([]);
  const [running, setRunning] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const playId = useRef(0);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [lines, running]);

  useEffect(() => {
    if (buildToken === 0) return;
    const current = ++playId.current;
    const starter = window.setTimeout(() => {
      if (playId.current !== current) return;
      setLines([]);
      setRunning(true);
      let index = 0;
      const tick = () => {
        if (playId.current !== current) return;
        const next = report.lines[index];
        if (!next) {
          setRunning(false);
          return;
        }
        index += 1;
        setLines((prev) => [...prev, next]);
        window.setTimeout(tick, next.stream === "stderr" ? 55 : 32);
      };
      tick();
    }, 0);
    return () => {
      playId.current += 1;
      window.clearTimeout(starter);
    };
  }, [buildToken, report]);

  const launch = () => {
    const current = ++playId.current;
    setLines([]);
    setRunning(true);
    let index = 0;
    const tick = () => {
      if (playId.current !== current) return;
      const next = report.lines[index];
      if (!next) {
        setRunning(false);
        return;
      }
      index += 1;
      setLines((prev) => [...prev, next]);
      window.setTimeout(tick, next.stream === "stderr" ? 55 : 32);
    };
    tick();
  };

  return (
    <div
      className="flex h-full min-h-[280px] flex-col overflow-hidden rounded-lg border border-border bg-[#0d1117] font-mono text-sm text-[#c9d1d9]"
      data-testid="docker-build-preview"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border/40 bg-muted/10 px-3 py-2 text-xs text-muted-foreground">
        <span>{t.header}</span>
        <Button
          type="button"
          size="sm"
          onClick={launch}
          disabled={running}
          className="touch-manipulation"
          data-testid="docker-build-run"
        >
          {running ? <Loader2Icon className="mr-2 size-4 animate-spin" /> : null}
          {running ? t.running : t.run}
        </Button>
      </div>
      <p className="border-b border-border/30 px-3 py-2 text-xs text-muted-foreground">{t.hint}</p>
      <div ref={scrollRef} className="flex-1 space-y-0.5 overflow-auto p-3 whitespace-pre-wrap">
        {lines.length === 0 ? (
          <p className="text-[#8b949e]">etudiant@thor:/lab$ {report.command}</p>
        ) : (
          lines.map((line, index) => (
            <p
              key={`${index}-${line.text.slice(0, 24)}`}
              className={line.stream === "stderr" || line.text.includes("ERROR") ? "text-[#ff7b72]" : "text-[#c9d1d9]"}
            >
              {line.text || " "}
            </p>
          ))
        )}
      </div>
    </div>
  );
}
