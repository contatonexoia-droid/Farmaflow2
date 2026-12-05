export interface StoreOptionItem {
  id: string;
  name: string;
  isMatrix?: boolean;
  csatEnabled?: boolean;
}

export interface AvailableAgentOption {
  id: string;
  name: string;
  storeId: string;
  storeName: string;
}

export interface AvailableChannelOption {
  value: string;
  label: string;
  count: number;
}

export interface StoreGoalView {
  targetRevenue: number;
  targetConversionRate: number;
  targetFirstResponseMinutes: number;
  targetCsat: number;
  chatsPerAgentHour: number;
  hasGoal: boolean;
}

export interface StoreGoalFormData {
  store_id: string;
  month_ref: string;
  target_revenue: number;
  target_conversion_rate: number;
  target_first_response_minutes: number;
  target_csat: number;
  chats_per_agent_hour: number;
  hasGoal?: boolean;
}

export interface StoreComparisonItem {
  rank?: number;
  storeId: string;
  storeName: string;
  isMatrix: boolean;
  totalConversations: number;
  closedConversations: number;
  openConversations: number;
  avgFirstResponseSeconds: number | null;
  avgFirstResponseMinutes: number | null;
  conversionRate: number;
  convertedCount: number;
  revenueGenerated: number;
  chatRevenue: number;
  abandonmentRate: number;
  abandonedCount: number;
  pickupInStoreCount: number;
  csatAverage: number | null;
  csatTotalAnswered: number;
  csatEnabled: boolean;
  goal?: StoreGoalView;
  revenueProgressPct?: number | null;
  conversionProgressPct?: number;
  conversionHit?: boolean;
  responseTimeHit?: boolean;
  csatHit?: boolean;
  overallScore?: number;
}

export interface StaffingRecommendationData {
  chatsPerAgentHour: number;
  daysInPeriod: number;
  peakRecommendedAgents: number;
  hourly: Array<{
    hour: number;
    label: string;
    totalCount: number;
    avgChatsPerHour: number;
    suggestedAgents: number;
    isPeak: boolean;
  }>;
  windows: Array<{
    startHour: number;
    endHour: number;
    label: string;
    avgChatsPerHour: number;
    peakChatsPerHour: number;
    suggestedAgents: number;
    isPeak: boolean;
  }>;
}

export interface VolumeAnomalyAlertData {
  isAboveNormal: boolean;
  currentTodayCount: number;
  baselineAvgCount: number;
  percentAbove: number;
  currentHourRange: string;
  suggestedExtraAgents: number;
}

export interface OverviewData {
  isNetworkCapable?: boolean;
  isConsolidatedView?: boolean;
  activeScopeLabel?: string;
  goalMonthRef?: string;
  appliedFilters?: {
    storeId: string;
    agentId: string;
    channel: string;
  };
  availableStores?: StoreOptionItem[];
  availableAgents?: AvailableAgentOption[];
  availableChannels?: AvailableChannelOption[];
  storesComparison?: StoreComparisonItem[];
  storesRanking?: StoreComparisonItem[];
  networkCsatSummary?: {
    activeStoresCount: number;
    totalStoresCount: number;
    byStoreId: Record<string, boolean>;
  };
  period: {
    from: string;
    to: string;
    abandonHours: number;
  };
  kpis: {
    totalConversations: number;
    closedConversations: number;
    openConversations: number;
    avgFirstResponseSeconds: number | null;
    conversionRate: number;
    convertedCount: number;
    revenueGenerated: number;
    abandonmentRate: number;
    abandonedCount: number;
    botAloneRate: number;
    botAloneCount: number;
    humanHandoffRate: number;
    humanHandoffCount: number;
    csatAverage: number | null;
    csatTotalAnswered: number;
    csatTotalSent: number;
    csatResponseRate: number;
    csatDistribution: {
      rating1: number;
      rating2: number;
      rating3: number;
      rating4: number;
      rating5: number;
    };
  };
  closeReasons: Array<{
    reason: string;
    label: string;
    count: number;
    percentage: number;
  }>;
  hourlyDistribution: Array<{
    hour: number;
    label: string;
    count: number;
  }>;
  peakHoursLabel: string;
  staffingRecommendation?: StaffingRecommendationData;
  volumeAnomalyAlert?: VolumeAnomalyAlertData;
  agentsRanking: Array<{
    agentId: string;
    agentName: string;
    storeId?: string;
    storeName?: string;
    attendedCount: number;
    closedCount: number;
    salesCount: number;
    conversionRate: number;
    avgFirstResponseSeconds: number | null;
    csatAverage: number | null;
    csatCount: number;
  }>;
  lowRatings: Array<{
    id: string;
    conversationId: string;
    storeId?: string;
    storeName?: string;
    customerName: string;
    customerPhone: string;
    agentName: string;
    rating: number;
    rawReply: string;
    answeredAt: string;
    closeReason: string | null;
  }>;
}
