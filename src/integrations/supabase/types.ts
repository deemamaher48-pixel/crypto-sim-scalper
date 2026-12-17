export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      api_credentials: {
        Row: {
          api_key: string
          api_secret: string
          testnet: boolean
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          api_key: string
          api_secret: string
          testnet?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          api_key?: string
          api_secret?: string
          testnet?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      bot_settings: {
        Row: {
          ema_fast: number
          ema_slow: number
          enabled: boolean
          interval: string
          max_daily_loss_usdt: number
          max_trades_per_day: number
          mode: string
          paper_btc: number
          paper_usdt: number
          position_usdt: number
          rsi_overbought: number
          rsi_oversold: number
          rsi_period: number
          stop_loss_pct: number
          symbol: string
          take_profit_pct: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          ema_fast?: number
          ema_slow?: number
          enabled?: boolean
          interval?: string
          max_daily_loss_usdt?: number
          max_trades_per_day?: number
          mode?: string
          paper_btc?: number
          paper_usdt?: number
          position_usdt?: number
          rsi_overbought?: number
          rsi_oversold?: number
          rsi_period?: number
          stop_loss_pct?: number
          symbol?: string
          take_profit_pct?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          ema_fast?: number
          ema_slow?: number
          enabled?: boolean
          interval?: string
          max_daily_loss_usdt?: number
          max_trades_per_day?: number
          mode?: string
          paper_btc?: number
          paper_usdt?: number
          position_usdt?: number
          rsi_overbought?: number
          rsi_oversold?: number
          rsi_period?: number
          stop_loss_pct?: number
          symbol?: string
          take_profit_pct?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      brain_rejections: {
        Row: {
          created_at: string
          details: NonNullable<Json>
          event_key: string
          id: string
          planned_entry: number | null
          reason: string
          side: string
          sl_pts: number | null
          strategy: string
          symbol: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          details?: NonNullable<Json>
          event_key: string
          id?: string
          planned_entry?: number | null
          reason: string
          side: string
          sl_pts?: number | null
          strategy: string
          symbol: string
        }
        Update: {
          created_at?: string
          details?: NonNullable<Json>
          event_key?: string
          id?: string
          planned_entry?: number | null
          reason?: string
          side?: string
          sl_pts?: number | null
          strategy?: string
          symbol?: string
        }
        Relationships: []
      }
      brain_signals: {
        Row: {
          bar_time: number | null
          broker_ticket: number | null
          command_id: string | null
          created_at: string
          entry: number
          execution_mode: string
          id: string
          lot: number
          outcome: string | null
          planned_risk_usd: number | null
          realized_pnl: number | null
          regime: string
          resolved_at: string | null
          score: number
          side: string
          sl_pts: number
          stop: number
          strategy: string
          symbol: string
          target: number
          type: string
          why: string
        }
        ComputedFields: never
        Insert: {
          bar_time?: number | null
          broker_ticket?: number | null
          command_id?: string | null
          created_at?: string
          entry: number
          execution_mode?: string
          id?: string
          lot: number
          outcome?: string | null
          planned_risk_usd?: number | null
          realized_pnl?: number | null
          regime: string
          resolved_at?: string | null
          score: number
          side: string
          sl_pts: number
          stop: number
          strategy?: string
          symbol: string
          target: number
          type: string
          why?: string
        }
        Update: {
          bar_time?: number | null
          broker_ticket?: number | null
          command_id?: string | null
          created_at?: string
          entry?: number
          execution_mode?: string
          id?: string
          lot?: number
          outcome?: string | null
          planned_risk_usd?: number | null
          realized_pnl?: number | null
          regime?: string
          resolved_at?: string | null
          score?: number
          side?: string
          sl_pts?: number
          stop?: number
          strategy?: string
          symbol?: string
          target?: number
          type?: string
          why?: string
        }
        Relationships: []
      }
      channel_announcements: {
        Row: {
          created_at: string
          error: string | null
          event_key: string
          message_id: number | null
          status: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          error?: string | null
          event_key: string
          message_id?: number | null
          status?: string
        }
        Update: {
          created_at?: string
          error?: string | null
          event_key?: string
          message_id?: number | null
          status?: string
        }
        Relationships: []
      }
      channel_signal_events: {
        Row: {
          created_at: string
          error: string | null
          event_key: string
          id: string
          message_id: number | null
          status: string
          ticket: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          error?: string | null
          event_key: string
          id?: string
          message_id?: number | null
          status?: string
          ticket: number
        }
        Update: {
          created_at?: string
          error?: string | null
          event_key?: string
          id?: string
          message_id?: number | null
          status?: string
          ticket?: number
        }
        Relationships: [
          {
            foreignKeyName: "channel_signal_events_ticket_fkey"
            columns: ["ticket"]
            isOneToOne: false
            referencedRelation: "channel_signals"
            referencedColumns: ["ticket"]
          },
        ]
      }
      channel_signals: {
        Row: {
          close_kind: string | null
          close_price: number | null
          closed_at: string | null
          created_at: string
          current_sl: number | null
          entry: number
          last_broadcast_r: number
          lot: number | null
          message_id: number | null
          r_multiple: number | null
          realized_pnl: number | null
          side: string
          sl: number | null
          sl_pts: number | null
          status: string
          strategy: string
          symbol: string
          ticket: number
          tp: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          close_kind?: string | null
          close_price?: number | null
          closed_at?: string | null
          created_at?: string
          current_sl?: number | null
          entry: number
          last_broadcast_r?: number
          lot?: number | null
          message_id?: number | null
          r_multiple?: number | null
          realized_pnl?: number | null
          side: string
          sl?: number | null
          sl_pts?: number | null
          status?: string
          strategy?: string
          symbol: string
          ticket: number
          tp?: number | null
          updated_at?: string
        }
        Update: {
          close_kind?: string | null
          close_price?: number | null
          closed_at?: string | null
          created_at?: string
          current_sl?: number | null
          entry?: number
          last_broadcast_r?: number
          lot?: number | null
          message_id?: number | null
          r_multiple?: number | null
          realized_pnl?: number | null
          side?: string
          sl?: number | null
          sl_pts?: number | null
          status?: string
          strategy?: string
          symbol?: string
          ticket?: number
          tp?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      mt5_commands: {
        Row: {
          action: string
          comment: string | null
          created_at: string
          expires_at: string
          id: string
          lease_until: string | null
          lot: number | null
          reported_at: string | null
          result: Json | null
          sl: number | null
          status: string
          symbol: string
          ticket: number | null
          tp: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          action: string
          comment?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          lease_until?: string | null
          lot?: number | null
          reported_at?: string | null
          result?: Json | null
          sl?: number | null
          status?: string
          symbol?: string
          ticket?: number | null
          tp?: number | null
          updated_at?: string
        }
        Update: {
          action?: string
          comment?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          lease_until?: string | null
          lot?: number | null
          reported_at?: string | null
          result?: Json | null
          sl?: number | null
          status?: string
          symbol?: string
          ticket?: number | null
          tp?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      mt5_control: {
        Row: {
          allowed_symbols: string[]
          analysis_at: string | null
          analysis_status: string | null
          auto_manage: boolean
          brain_mode: string
          channel_broadcast_enabled: boolean
          dax_enabled: boolean
          dax_lot: number
          emergency_stop: boolean
          gold_enabled: boolean
          id: number
          lot: number
          max_lot: number
          max_per_day: number
          momentum_analysis_at: string | null
          momentum_analysis_status: string | null
          momentum_enabled: boolean
          nas_enabled: boolean
          nas_lot: number
          resume_pending: boolean
          scalp_analysis_at: string | null
          scalp_analysis_status: string | null
          scalp_enabled: boolean
          silver_analysis_at: string | null
          silver_analysis_status: string | null
          silver_enabled: boolean
          sl_points: number
          starting_balance: number | null
          strategy: string
          tp_points: number
          trading_started_at: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          allowed_symbols?: string[]
          analysis_at?: string | null
          analysis_status?: string | null
          auto_manage?: boolean
          brain_mode?: string
          channel_broadcast_enabled?: boolean
          dax_enabled?: boolean
          dax_lot?: number
          emergency_stop?: boolean
          gold_enabled?: boolean
          id?: number
          lot?: number
          max_lot?: number
          max_per_day?: number
          momentum_analysis_at?: string | null
          momentum_analysis_status?: string | null
          momentum_enabled?: boolean
          nas_enabled?: boolean
          nas_lot?: number
          resume_pending?: boolean
          scalp_analysis_at?: string | null
          scalp_analysis_status?: string | null
          scalp_enabled?: boolean
          silver_analysis_at?: string | null
          silver_analysis_status?: string | null
          silver_enabled?: boolean
          sl_points?: number
          starting_balance?: number | null
          strategy?: string
          tp_points?: number
          trading_started_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          allowed_symbols?: string[]
          analysis_at?: string | null
          analysis_status?: string | null
          auto_manage?: boolean
          brain_mode?: string
          channel_broadcast_enabled?: boolean
          dax_enabled?: boolean
          dax_lot?: number
          emergency_stop?: boolean
          gold_enabled?: boolean
          id?: number
          lot?: number
          max_lot?: number
          max_per_day?: number
          momentum_analysis_at?: string | null
          momentum_analysis_status?: string | null
          momentum_enabled?: boolean
          nas_enabled?: boolean
          nas_lot?: number
          resume_pending?: boolean
          scalp_analysis_at?: string | null
          scalp_analysis_status?: string | null
          scalp_enabled?: boolean
          silver_analysis_at?: string | null
          silver_analysis_status?: string | null
          silver_enabled?: boolean
          sl_points?: number
          starting_balance?: number | null
          strategy?: string
          tp_points?: number
          trading_started_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      mt5_media_deliveries: {
        Row: {
          chat_id: number
          created_at: string
          error: string | null
          job_id: string
          kind: string
          message_id: number | null
          status: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
          error?: string | null
          job_id: string
          kind: string
          message_id?: number | null
          status?: string
        }
        Update: {
          chat_id?: number
          created_at?: string
          error?: string | null
          job_id?: string
          kind?: string
          message_id?: number | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "mt5_media_deliveries_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "mt5_media_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      mt5_media_jobs: {
        Row: {
          completed_at: string | null
          context: NonNullable<Json>
          created_at: string
          event: string
          event_key: string
          expires_at: string
          id: string
          leased_at: string | null
          result: string | null
          status: string
          symbol: string
          ticket: number | null
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          context?: NonNullable<Json>
          created_at?: string
          event: string
          event_key: string
          expires_at?: string
          id?: string
          leased_at?: string | null
          result?: string | null
          status?: string
          symbol: string
          ticket?: number | null
        }
        Update: {
          completed_at?: string | null
          context?: NonNullable<Json>
          created_at?: string
          event?: string
          event_key?: string
          expires_at?: string
          id?: string
          leased_at?: string | null
          result?: string | null
          status?: string
          symbol?: string
          ticket?: number | null
        }
        Relationships: []
      }
      mt5_media_settings: {
        Row: {
          audio_enabled: boolean
          capabilities: NonNullable<Json>
          enabled: boolean
          heartbeat_at: string | null
          id: number
          updated_at: string
          video_enabled: boolean
        }
        ComputedFields: never
        Insert: {
          audio_enabled?: boolean
          capabilities?: NonNullable<Json>
          enabled?: boolean
          heartbeat_at?: string | null
          id?: number
          updated_at?: string
          video_enabled?: boolean
        }
        Update: {
          audio_enabled?: boolean
          capabilities?: NonNullable<Json>
          enabled?: boolean
          heartbeat_at?: string | null
          id?: number
          updated_at?: string
          video_enabled?: boolean
        }
        Relationships: []
      }
      mt5_rate_limits: {
        Row: {
          bucket: string
          hits: number
          window_start: string
        }
        ComputedFields: never
        Insert: {
          bucket: string
          hits: number
          window_start: string
        }
        Update: {
          bucket?: string
          hits?: number
          window_start?: string
        }
        Relationships: []
      }
      mt5_status: {
        Row: {
          id: number
          payload: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: number
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          id?: number
          payload?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: []
      }
      mt5_trade_pnl: {
        Row: {
          day: string
          profit: number
          session_started_at: string
          strategy: string
          ticket: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          day: string
          profit: number
          session_started_at: string
          strategy?: string
          ticket: number
          updated_at?: string
        }
        Update: {
          day?: string
          profit?: number
          session_started_at?: string
          strategy?: string
          ticket?: number
          updated_at?: string
        }
        Relationships: []
      }
      news_calendar_cache: {
        Row: {
          events: Json | null
          fetched_at: string | null
          id: number
          tried_at: string | null
        }
        ComputedFields: never
        Insert: {
          events?: Json | null
          fetched_at?: string | null
          id?: number
          tried_at?: string | null
        }
        Update: {
          events?: Json | null
          fetched_at?: string | null
          id?: number
          tried_at?: string | null
        }
        Relationships: []
      }
      p8_monitor_settings: {
        Row: {
          activated_at: string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          activated_at?: string | null
          id?: number
        }
        Update: {
          activated_at?: string | null
          id?: number
        }
        Relationships: []
      }
      p8_notifications: {
        Row: {
          chat_id: number
          created_at: string
          event_key: string
          status: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
          event_key: string
          status?: string
        }
        Update: {
          chat_id?: number
          created_at?: string
          event_key?: string
          status?: string
        }
        Relationships: []
      }
      paper_services: {
        Row: {
          enabled: boolean
          last_message: string
          last_tick_at: string | null
          lease_token: string | null
          lease_until: string | null
          state: NonNullable<Json>
          user_id: string
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          last_message?: string
          last_tick_at?: string | null
          lease_token?: string | null
          lease_until?: string | null
          state?: NonNullable<Json>
          user_id: string
        }
        Update: {
          enabled?: boolean
          last_message?: string
          last_tick_at?: string | null
          lease_token?: string | null
          lease_until?: string | null
          state?: NonNullable<Json>
          user_id?: string
        }
        Relationships: []
      }
      telegram_admins: {
        Row: {
          chat_id: number
          created_at: string
          panel_message_id: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
          panel_message_id?: number | null
          user_id: string
        }
        Update: {
          chat_id?: number
          created_at?: string
          panel_message_id?: number | null
          user_id?: string
        }
        Relationships: []
      }
      tg_followers: {
        Row: {
          chat_id: number
          created_at: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
        }
        Update: {
          chat_id?: number
          created_at?: string
        }
        Relationships: []
      }
      tg_license_keys: {
        Row: {
          code: string
          created_at: string
          days: number
          used_at: string | null
          used_by: number | null
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          days: number
          used_at?: string | null
          used_by?: number | null
        }
        Update: {
          code?: string
          created_at?: string
          days?: number
          used_at?: string | null
          used_by?: number | null
        }
        Relationships: []
      }
      tg_subscribers: {
        Row: {
          chat_id: number
          created_at: string
          expires_at: string
        }
        ComputedFields: never
        Insert: {
          chat_id: number
          created_at?: string
          expires_at: string
        }
        Update: {
          chat_id?: number
          created_at?: string
          expires_at?: string
        }
        Relationships: []
      }
      trades: {
        Row: {
          closed_at: string | null
          entry_price: number
          entry_reason: string | null
          exit_price: number | null
          exit_reason: string | null
          id: string
          mode: string
          opened_at: string
          pnl: number | null
          qty: number
          side: string
          status: string
          stop_price: number
          symbol: string
          target_price: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          closed_at?: string | null
          entry_price: number
          entry_reason?: string | null
          exit_price?: number | null
          exit_reason?: string | null
          id?: string
          mode?: string
          opened_at?: string
          pnl?: number | null
          qty: number
          side?: string
          status?: string
          stop_price: number
          symbol: string
          target_price: number
          user_id: string
        }
        Update: {
          closed_at?: string | null
          entry_price?: number
          entry_reason?: string | null
          exit_price?: number | null
          exit_reason?: string | null
          id?: string
          mode?: string
          opened_at?: string
          pnl?: number | null
          qty?: number
          side?: string
          status?: string
          stop_price?: number
          symbol?: string
          target_price?: number
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      vps_tasks: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          leased_at: string | null
          reported_at: string | null
          result: string | null
          status: string
          task: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at?: string
          id?: string
          leased_at?: string | null
          reported_at?: string | null
          result?: string | null
          status?: string
          task: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          leased_at?: string | null
          reported_at?: string | null
          result?: string | null
          status?: string
          task?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      claim_paper_service: {
        Args: { p_token: string; p_user: string }
        Returns: boolean
      }
      commit_paper_service: {
        Args: {
          p_message: string
          p_state: Json
          p_tick: boolean
          p_token: string
          p_user: string
        }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      mt5_expire_commands: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      mt5_lease_commands: {
        Args: { p_lease_sec?: number; p_limit?: number }
        Returns: {
          action: string
          comment: string
          id: string
          lot: number
          sl: number
          symbol: string
          ticket: number
          tp: number
          ttl: number
        }[]
      }
      mt5_rate_hit: {
        Args: { p_bucket: string; p_max: number; p_window_sec: number }
        Returns: boolean
      }
      mt5_report_command: {
        Args: { p_id: string; p_result: Json; p_success: boolean }
        Returns: string
      }
      p8_report_stats: { Args: { p_from: string; p_to: string }; Returns: Json }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
