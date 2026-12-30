import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import type { Cleared } from "../shared/dashboard";
import { NO_LEVELS } from "../shared/levels";
import { getCleared } from "../shared/rpc";
import { buildTree, findUnit } from "../shared/units";
import { errorText } from "./errors";
import { useProgressLanguage } from "./language";
import { ShowMoreRow, usePaged } from "./show-more";
import { TicketDialogs } from "./ticket-dialog";
import { Fold, UnitList } from "./units";

interface ClearedProps {
  colors: PluginWorkspacePanelProps["theme"]["colors"];
  hostId: string;
  workspaceId: string;
  workspaceDirectory: string;
  cleared: Cleared;
  compact: boolean;
  navigation: PluginWorkspacePanelProps["navigation"];
  now: number;
}

// The finished tickets that were cleared from the run, in one row under the
// others that opens in place. They are read only once it is open.
export function ClearedTickets(props: ClearedProps) {
  const { messages: m } = useProgressLanguage();
  const { colors, workspaceId, cleared } = props;
  if (!cleared.done && !cleared.skipped) return null;
  return (
    <Fold
      colors={colors}
      id={`${workspaceId} cleared`}
      icon={cleared.done ? "Check" : "CircleSlash"}
      iconColor={cleared.done ? colors.statusSuccess : colors.foregroundMuted}
      label={[cleared.done ? m.doneCount(cleared.done) : "", cleared.skipped ? m.skippedCount(cleared.skipped) : ""].filter(Boolean).join(m.listSeparator)}
      estimateMin={0}
    >
      <ClearedList {...props} />
    </Fold>
  );
}

// The last one finished comes first.
function ClearedList({ colors, hostId, workspaceId, workspaceDirectory, cleared, compact, navigation, now }: ClearedProps) {
  const { messages: m } = useProgressLanguage();
  const read = useRpc(getCleared);
  const query = useQuery({
    queryKey: ["progress", "cleared", hostId, workspaceDirectory, cleared.done, cleared.skipped],
    queryFn: () => read({ workspaceDirectory }),
    placeholderData: keepPreviousData,
  });
  const units = useMemo(() => {
    const list = query.data ? buildTree(workspaceDirectory, query.data, NO_LEVELS).units : [];
    return list.sort((a, b) => Date.parse(b.ticket.statusSince) - Date.parse(a.ticket.statusSince));
  }, [query.data, workspaceDirectory]);
  const paged = usePaged(units);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  if (query.isPending) return <ActivityIndicator color={colors.foregroundMuted} accessibilityLabel={m.loadingProgress} style={{ padding: 12 }} />;
  if (query.error)
    return (
      <Text accessibilityRole="alert" selectable style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18, padding: 10 }}>
        {m.readClearedError(errorText(query.error, m.unknownError))}
      </Text>
    );
  return (
    <>
      <UnitList colors={colors} units={paged.shown} workspaceId={workspaceId} workspaceRunning={false} now={now} onOpen={setOpenTicket} />
      <ShowMoreRow colors={colors} total={units.length} paged={paged} />
      <TicketDialogs
        colors={colors}
        openKey={openTicket}
        unit={openTicket ? findUnit(units, openTicket) : undefined}
        onClose={() => setOpenTicket(null)}
        now={now}
        liveness="paused"
        compact={compact}
        context={{ workspaceId, workspaceDirectory, navigation }}
      />
    </>
  );
}
