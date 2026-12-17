export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

// Outreach unions, shared across Row/Insert/Update below
export type EmailSource = 'website' | 'lusha' | 'manual' | 'referral' | 'other'
export type LeadSource =
  | 'places'
  | 'lusha'
  | 'import'
  | 'manual'
  | 'referral'
  | 'other'
  | 'theirstack'
  | 'state_license'
  | 'state_filing'
export type TaskKind = 'general' | 'call'
// 025_roles.sql: setters work New and Contacted, closers from Qualified on,
// managers (and the owner) see everything
export type TeamRole = 'owner' | 'manager' | 'closer' | 'setter'
export type MeetingSource = 'manual' | 'setter' | 'website'
export type MeetingStatus = 'booked' | 'cancelled'
export type StageOwnerRole = 'setter' | 'closer'
export type OutreachRunStatus =
  | 'scheduled'
  | 'preparing'
  | 'awaiting_review'
  | 'sending'
  | 'completed'
  | 'failed'
  | 'cancelled'
export type OutreachMode = 'manual' | 'auto'
// 'invalid' is for a paid mailbox verifier, not built yet
export type EmailCheck = 'ok' | 'no_mail' | 'invalid'
export type OutreachEmailStatus = 'blocked' | 'draft' | 'approved' | 'queued' | 'sent' | 'failed' | 'skipped'
export type SequenceState = 'active' | 'finished' | 'stopped'
export type OutreachMessageKind = 'outreach' | 'seed' | 'test'
export type SeedPlacement = 'inbox' | 'promotions' | 'spam' | 'missing'
export type MailboxStatus = 'connected' | 'needs_reconnect'
export type OutreachHook =
  | 'no_site'
  | 'no_booking'
  | 'request_only'
  | 'not_mobile'
  | 'slow'
  | 'outdated'
  | 'seo_local'
  | 'generic'
  | 'job_post'
export type OutreachAuthor = 'human' | 'claude' | 'claude_edited'
export type SignalSource = 'theirstack' | 'manual'
export type SignalKind = 'job_post' | 'technology'
export type SignalFit = 'pending' | 'fit' | 'not_fit'
export type SignalTarget = 'agency' | 'trades' | 'dealer' | 'property' | 'other'
export type SignalStatus = 'new' | 'lead_created' | 'matched_existing' | 'discarded'
export type ReplyClass =
  | 'interested'
  | 'not_now'
  | 'wrong_person'
  | 'unsubscribe'
  | 'out_of_office'
  | 'other'
export type SuppressionReason = 'unsubscribe' | 'hard_bounce' | 'spam_complaint' | 'manual'

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string
          email: string
          full_name: string | null
          created_at: string
        }
        Insert: {
          id: string
          email: string
          full_name?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          email?: string
          full_name?: string | null
          created_at?: string
        }
        Relationships: []
      }
      pipelines: {
        Row: {
          id: string
          name: string
          created_at: string
        }
        Insert: {
          id?: string
          name: string
          created_at?: string
        }
        Update: {
          id?: string
          name?: string
          created_at?: string
        }
        Relationships: []
      }
      stages: {
        Row: {
          id: string
          pipeline_id: string
          name: string
          color: string
          order_index: number
          owner_role: StageOwnerRole | null
          created_at: string
        }
        Insert: {
          id?: string
          pipeline_id: string
          name: string
          color?: string
          order_index?: number
          owner_role?: StageOwnerRole | null
          created_at?: string
        }
        Update: {
          id?: string
          pipeline_id?: string
          name?: string
          color?: string
          order_index?: number
          owner_role?: StageOwnerRole | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'stages_pipeline_id_fkey'
            columns: ['pipeline_id']
            referencedRelation: 'pipelines'
            referencedColumns: ['id']
          }
        ]
      }
      leads: {
        Row: {
          id: string
          stage_id: string
          company_name: string | null
          contact_name: string
          email: string | null
          phone: string | null
          value: number | null
          payment_terms: 'one_time' | 'monthly' | 'hourly' | null
          notes: string | null
          job_title: string | null
          website: string | null
          city: string | null
          region: string | null
          country: string | null
          vertical: string | null
          staff_size: number | null
          linkedin_url: string | null
          email_source: EmailSource | null
          lead_source: LeadSource | null
          source_ref: string | null
          google_place_id: string | null
          google_rating: number | null
          google_review_count: number | null
          owner_name: string | null
          signals: Json
          audit: Json | null
          audited_at: string | null
          casl_confirmed_at: string | null
          casl_confirmed_by: string | null
          casl_note: string | null
          assigned_to: string | null
          assigned_at: string | null
          setter_id: string | null
          // Can the email's domain receive mail (028). Optional until 028 is run.
          email_check?: EmailCheck | null
          // The address that was checked: a result for an old address doesn't count
          email_checked_address?: string | null
          email_checked_at?: string | null
          position_index: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          stage_id: string
          company_name?: string | null
          contact_name: string
          email?: string | null
          phone?: string | null
          value?: number | null
          payment_terms?: 'one_time' | 'monthly' | 'hourly' | null
          notes?: string | null
          job_title?: string | null
          website?: string | null
          city?: string | null
          region?: string | null
          country?: string | null
          vertical?: string | null
          staff_size?: number | null
          linkedin_url?: string | null
          email_source?: EmailSource | null
          lead_source?: LeadSource | null
          source_ref?: string | null
          google_place_id?: string | null
          google_rating?: number | null
          google_review_count?: number | null
          owner_name?: string | null
          signals?: Json
          audit?: Json | null
          audited_at?: string | null
          casl_confirmed_at?: string | null
          casl_confirmed_by?: string | null
          casl_note?: string | null
          assigned_to?: string | null
          assigned_at?: string | null
          setter_id?: string | null
          email_check?: EmailCheck | null
          email_checked_address?: string | null
          email_checked_at?: string | null
          position_index?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          stage_id?: string
          company_name?: string | null
          contact_name?: string
          email?: string | null
          phone?: string | null
          value?: number | null
          payment_terms?: 'one_time' | 'monthly' | 'hourly' | null
          notes?: string | null
          job_title?: string | null
          website?: string | null
          city?: string | null
          region?: string | null
          country?: string | null
          vertical?: string | null
          staff_size?: number | null
          linkedin_url?: string | null
          email_source?: EmailSource | null
          lead_source?: LeadSource | null
          source_ref?: string | null
          google_place_id?: string | null
          google_rating?: number | null
          google_review_count?: number | null
          owner_name?: string | null
          signals?: Json
          audit?: Json | null
          audited_at?: string | null
          casl_confirmed_at?: string | null
          casl_confirmed_by?: string | null
          casl_note?: string | null
          assigned_to?: string | null
          assigned_at?: string | null
          setter_id?: string | null
          email_check?: EmailCheck | null
          email_checked_address?: string | null
          email_checked_at?: string | null
          position_index?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'leads_stage_id_fkey'
            columns: ['stage_id']
            referencedRelation: 'stages'
            referencedColumns: ['id']
          }
        ]
      }
      activities: {
        Row: {
          id: string
          lead_id: string
          type: 'note' | 'call' | 'email' | 'meeting'
          title: string
          description: string | null
          meta: Json
          created_at: string
        }
        Insert: {
          id?: string
          lead_id: string
          type: 'note' | 'call' | 'email' | 'meeting'
          title: string
          description?: string | null
          meta?: Json
          created_at?: string
        }
        Update: {
          id?: string
          lead_id?: string
          type?: 'note' | 'call' | 'email' | 'meeting'
          title?: string
          description?: string | null
          meta?: Json
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'activities_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'leads'
            referencedColumns: ['id']
          }
        ]
      }
      meetings: {
        Row: {
          id: string
          lead_id: string
          meeting_date: string
          title: string
          attendee_name: string
          attendee_role: 'employee' | 'decision_maker' | null
          field_of_work: string | null
          notes: string | null
          outcome: string | null
          // Booked calls (027_booking.sql); NULL host = logged by hand
          host_id: string | null
          booked_by: string | null
          ends_at: string | null
          blocked_until: string | null
          source: MeetingSource
          status: MeetingStatus
          outlook_event_id: string | null
          join_url: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          lead_id: string
          meeting_date: string
          title: string
          attendee_name: string
          attendee_role?: 'employee' | 'decision_maker' | null
          field_of_work?: string | null
          notes?: string | null
          outcome?: string | null
          host_id?: string | null
          booked_by?: string | null
          ends_at?: string | null
          blocked_until?: string | null
          source?: MeetingSource
          status?: MeetingStatus
          outlook_event_id?: string | null
          join_url?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          lead_id?: string
          meeting_date?: string
          title?: string
          attendee_name?: string
          attendee_role?: 'employee' | 'decision_maker' | null
          field_of_work?: string | null
          notes?: string | null
          outcome?: string | null
          host_id?: string | null
          booked_by?: string | null
          ends_at?: string | null
          blocked_until?: string | null
          source?: MeetingSource
          status?: MeetingStatus
          outlook_event_id?: string | null
          join_url?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'meetings_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'leads'
            referencedColumns: ['id']
          }
        ]
      }
      tasks: {
        Row: {
          id: string
          lead_id: string
          title: string
          description: string | null
          due_date: string
          status: 'pending' | 'completed'
          completed_at: string | null
          kind: TaskKind
          created_at: string
        }
        Insert: {
          id?: string
          lead_id: string
          title: string
          description?: string | null
          due_date: string
          status?: 'pending' | 'completed'
          completed_at?: string | null
          kind?: TaskKind
          created_at?: string
        }
        Update: {
          id?: string
          lead_id?: string
          title?: string
          description?: string | null
          due_date?: string
          status?: 'pending' | 'completed'
          completed_at?: string | null
          kind?: TaskKind
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'tasks_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'leads'
            referencedColumns: ['id']
          }
        ]
      }
      outreach_runs: {
        Row: {
          id: string
          status: OutreachRunStatus
          mode: OutreachMode
          scheduled_for: string
          started_at: string | null
          finished_at: string | null
          created_by: string | null
          summary: Json
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          status?: OutreachRunStatus
          mode?: OutreachMode
          scheduled_for?: string
          started_at?: string | null
          finished_at?: string | null
          created_by?: string | null
          summary?: Json
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          status?: OutreachRunStatus
          mode?: OutreachMode
          scheduled_for?: string
          started_at?: string | null
          finished_at?: string | null
          created_by?: string | null
          summary?: Json
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'outreach_runs_created_by_fkey'
            columns: ['created_by']
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          }
        ]
      }
      outreach_emails: {
        Row: {
          id: string
          lead_id: string
          run_id: string | null
          status: OutreachEmailStatus
          blocked_reason: string | null
          audit: Json
          primary_hook: OutreachHook | null
          steps: Json
          opener: string | null
          template_key: string | null
          draft_steps: Json | null
          // A half-price batch the draft is waiting in (029)
          draft_batch_id?: string | null
          draft_batch_at?: string | null
          drafted_at: string | null
          last_error: string | null
          author: OutreachAuthor | null
          model: string | null
          instantly_campaign_id: string | null
          instantly_lead_id: string | null
          approved_at: string | null
          sent_at: string | null
          opened_at: string | null
          open_count: number
          replied_at: string | null
          reply_class: ReplyClass | null
          bounced_at: string | null
          unsubscribed_at: string | null
          is_example: boolean
          linkedin_draft: string | null
          stats_synced_at: string | null
          queued_at: string | null
          sequence_state: SequenceState | null
          next_step: number | null
          next_step_at: string | null
          stopped_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          lead_id: string
          run_id?: string | null
          status?: OutreachEmailStatus
          blocked_reason?: string | null
          audit?: Json
          primary_hook?: OutreachHook | null
          steps?: Json
          opener?: string | null
          template_key?: string | null
          draft_steps?: Json | null
          draft_batch_id?: string | null
          draft_batch_at?: string | null
          drafted_at?: string | null
          last_error?: string | null
          author?: OutreachAuthor | null
          model?: string | null
          instantly_campaign_id?: string | null
          instantly_lead_id?: string | null
          approved_at?: string | null
          sent_at?: string | null
          opened_at?: string | null
          open_count?: number
          replied_at?: string | null
          reply_class?: ReplyClass | null
          bounced_at?: string | null
          unsubscribed_at?: string | null
          is_example?: boolean
          linkedin_draft?: string | null
          stats_synced_at?: string | null
          queued_at?: string | null
          sequence_state?: SequenceState | null
          next_step?: number | null
          next_step_at?: string | null
          stopped_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          lead_id?: string
          run_id?: string | null
          status?: OutreachEmailStatus
          blocked_reason?: string | null
          audit?: Json
          primary_hook?: OutreachHook | null
          steps?: Json
          opener?: string | null
          template_key?: string | null
          draft_steps?: Json | null
          draft_batch_id?: string | null
          draft_batch_at?: string | null
          drafted_at?: string | null
          last_error?: string | null
          author?: OutreachAuthor | null
          model?: string | null
          instantly_campaign_id?: string | null
          instantly_lead_id?: string | null
          approved_at?: string | null
          sent_at?: string | null
          opened_at?: string | null
          open_count?: number
          replied_at?: string | null
          reply_class?: ReplyClass | null
          bounced_at?: string | null
          unsubscribed_at?: string | null
          is_example?: boolean
          linkedin_draft?: string | null
          stats_synced_at?: string | null
          queued_at?: string | null
          sequence_state?: SequenceState | null
          next_step?: number | null
          next_step_at?: string | null
          stopped_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'outreach_emails_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'leads'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'outreach_emails_run_id_fkey'
            columns: ['run_id']
            referencedRelation: 'outreach_runs'
            referencedColumns: ['id']
          }
        ]
      }
      outreach_messages: {
        Row: {
          id: string
          email_id: string | null
          kind: OutreachMessageKind
          step: number | null
          to_address: string
          subject: string | null
          graph_message_id: string | null
          internet_message_id: string | null
          conversation_id: string | null
          sent_at: string
          placement: SeedPlacement | null
          placement_checked_at: string | null
        }
        Insert: {
          id?: string
          email_id?: string | null
          kind?: OutreachMessageKind
          step?: number | null
          to_address: string
          subject?: string | null
          graph_message_id?: string | null
          internet_message_id?: string | null
          conversation_id?: string | null
          sent_at?: string
          placement?: SeedPlacement | null
          placement_checked_at?: string | null
        }
        Update: {
          id?: string
          email_id?: string | null
          kind?: OutreachMessageKind
          step?: number | null
          to_address?: string
          subject?: string | null
          graph_message_id?: string | null
          internet_message_id?: string | null
          conversation_id?: string | null
          sent_at?: string
          placement?: SeedPlacement | null
          placement_checked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'outreach_messages_email_id_fkey'
            columns: ['email_id']
            referencedRelation: 'outreach_emails'
            referencedColumns: ['id']
          }
        ]
      }
      lead_signals: {
        Row: {
          id: string
          lead_id: string | null
          source: SignalSource
          external_id: string
          kind: SignalKind
          region: string | null
          job_title: string | null
          matched_term: string | null
          job_url: string | null
          posted_at: string | null
          location: string | null
          state_code: string | null
          country_code: string | null
          company_name: string | null
          company_domain: string | null
          company_linkedin_url: string | null
          employee_count: number | null
          industry: string | null
          hiring_team: Json
          excerpt: string | null
          fit: SignalFit
          fit_target: SignalTarget | null
          fit_reason: string | null
          fit_checked_at: string | null
          status: SignalStatus
          created_at: string
        }
        Insert: {
          id?: string
          lead_id?: string | null
          source: SignalSource
          external_id: string
          kind?: SignalKind
          region?: string | null
          job_title?: string | null
          matched_term?: string | null
          job_url?: string | null
          posted_at?: string | null
          location?: string | null
          state_code?: string | null
          country_code?: string | null
          company_name?: string | null
          company_domain?: string | null
          company_linkedin_url?: string | null
          employee_count?: number | null
          industry?: string | null
          hiring_team?: Json
          excerpt?: string | null
          fit?: SignalFit
          fit_target?: SignalTarget | null
          fit_reason?: string | null
          fit_checked_at?: string | null
          status?: SignalStatus
          created_at?: string
        }
        Update: {
          id?: string
          lead_id?: string | null
          source?: SignalSource
          external_id?: string
          kind?: SignalKind
          region?: string | null
          job_title?: string | null
          matched_term?: string | null
          job_url?: string | null
          posted_at?: string | null
          location?: string | null
          state_code?: string | null
          country_code?: string | null
          company_name?: string | null
          company_domain?: string | null
          company_linkedin_url?: string | null
          employee_count?: number | null
          industry?: string | null
          hiring_team?: Json
          excerpt?: string | null
          fit?: SignalFit
          fit_target?: SignalTarget | null
          fit_reason?: string | null
          fit_checked_at?: string | null
          status?: SignalStatus
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'lead_signals_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'leads'
            referencedColumns: ['id']
          }
        ]
      }
      suppression_list: {
        Row: {
          id: string
          email: string | null
          domain: string | null
          reason: SuppressionReason
          added_at: string
        }
        Insert: {
          id?: string
          email?: string | null
          domain?: string | null
          reason: SuppressionReason
          added_at?: string
        }
        Update: {
          id?: string
          email?: string | null
          domain?: string | null
          reason?: SuppressionReason
          added_at?: string
        }
        Relationships: []
      }
      dismissed_leads: {
        Row: {
          id: string
          google_place_id: string | null
          website_host: string | null
          phone_digits: string | null
          company_name: string | null
          reason: string | null
          dismissed_by: string | null
          dismissed_at: string
        }
        Insert: {
          id?: string
          google_place_id?: string | null
          website_host?: string | null
          phone_digits?: string | null
          company_name?: string | null
          reason?: string | null
          dismissed_by?: string | null
          dismissed_at?: string
        }
        Update: {
          id?: string
          google_place_id?: string | null
          website_host?: string | null
          phone_digits?: string | null
          company_name?: string | null
          reason?: string | null
          dismissed_by?: string | null
          dismissed_at?: string
        }
        Relationships: []
      }
      copy_feedback: {
        Row: {
          id: string
          note: string
          vertical: string | null
          active: boolean
          email_id: string | null
          created_by: string | null
          created_at: string
        }
        Insert: {
          id?: string
          note: string
          vertical?: string | null
          active?: boolean
          email_id?: string | null
          created_by?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          note?: string
          vertical?: string | null
          active?: boolean
          email_id?: string | null
          created_by?: string | null
          created_at?: string
        }
        Relationships: []
      }
      team_members: {
        Row: {
          user_id: string
          role: TeamRole
          assign_seq: number
          active: boolean
          created_at: string
        }
        Insert: {
          user_id: string
          role?: TeamRole
          assign_seq?: number
          active?: boolean
          created_at?: string
        }
        Update: {
          user_id?: string
          role?: TeamRole
          assign_seq?: number
          active?: boolean
          created_at?: string
        }
        Relationships: []
      }
      calendar_connections: {
        // RLS on with no policies: only the admin key reads it (027_booking.sql)
        Row: {
          user_id: string
          address: string
          refresh_token_enc: string
          status: MailboxStatus
          connected_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          address: string
          refresh_token_enc: string
          status?: MailboxStatus
          connected_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          address?: string
          refresh_token_enc?: string
          status?: MailboxStatus
          connected_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      booking_hosts: {
        Row: {
          user_id: string
          active: boolean
          takes_website_calls: boolean
          timezone: string
          weekly_hours: Json
          buffer_minutes: number
          daily_cap: number
          updated_at: string
        }
        Insert: {
          user_id: string
          active?: boolean
          takes_website_calls?: boolean
          timezone?: string
          weekly_hours?: Json
          buffer_minutes?: number
          daily_cap?: number
          updated_at?: string
        }
        Update: {
          user_id?: string
          active?: boolean
          takes_website_calls?: boolean
          timezone?: string
          weekly_hours?: Json
          buffer_minutes?: number
          daily_cap?: number
          updated_at?: string
        }
        Relationships: []
      }
      booking_settings: {
        Row: {
          id: boolean
          website_enabled: boolean
          slot_minutes: number
          min_notice_hours: number
          max_days_ahead: number
          updated_at: string
        }
        Insert: {
          id?: boolean
          website_enabled?: boolean
          slot_minutes?: number
          min_notice_hours?: number
          max_days_ahead?: number
          updated_at?: string
        }
        Update: {
          id?: boolean
          website_enabled?: boolean
          slot_minutes?: number
          min_notice_hours?: number
          max_days_ahead?: number
          updated_at?: string
        }
        Relationships: []
      }
      outreach_settings: {
        Row: {
          key: string
          value: Json
          updated_at: string
        }
        Insert: {
          key: string
          value: Json
          updated_at?: string
        }
        Update: {
          key?: string
          value?: Json
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      move_lead: {
        Args: {
          p_lead_id: string
          p_new_stage_id: string
          // Null: the end of the column
          p_new_position: number | null
        }
        // Who has the lead afterwards (a move into Qualified hands it on)
        Returns: string | null
      }
      is_team_member: {
        Args: Record<string, never>
        Returns: boolean
      }
      my_role: {
        Args: Record<string, never>
        Returns: TeamRole | null
      }
      is_manager: {
        Args: Record<string, never>
        Returns: boolean
      }
      set_team_member: {
        Args: { p_user_id: string; p_role: 'manager' | 'closer' | 'setter' }
        Returns: undefined
      }
      set_member_active: {
        Args: { p_user_id: string; p_active: boolean }
        Returns: undefined
      }
      remove_team_member: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      assign_lead: {
        Args: { p_lead_id: string; p_user_id: string | null }
        Returns: undefined
      }
      share_out_unassigned: {
        Args: Record<string, never>
        Returns: number
      }
      // Who gets each of p_count new leads, taking turns (026)
      pick_assignees: {
        Args: { p_user_ids: string[]; p_count: number }
        Returns: string[]
      }
      outreach_mailbox_status: {
        Args: Record<string, never>
        Returns: {
          address: string
          status: MailboxStatus
          connected_at: string
          inbox_checked_at: string | null
        }[]
      }
      get_outreach_mailbox_secret: {
        Args: Record<string, never>
        Returns: {
          address: string
          refresh_token_enc: string
          status: MailboxStatus
          inbox_checked_at: string | null
        }[]
      }
      connect_outreach_mailbox: {
        Args: { p_address: string; p_refresh_token_enc: string }
        Returns: undefined
      }
      update_outreach_mailbox: {
        Args: { p_refresh_token_enc?: string; p_status?: MailboxStatus; p_inbox_checked_at?: string }
        Returns: undefined
      }
      disconnect_outreach_mailbox: {
        Args: Record<string, never>
        Returns: undefined
      }
      can_edit_lead: {
        Args: { p_lead_id: string }
        Returns: boolean
      }
      record_website_lead: {
        Args: { p: Json }
        Returns: string
      }
      connect_my_calendar: {
        Args: { p_address: string; p_refresh_token_enc: string }
        Returns: undefined
      }
      disconnect_my_calendar: {
        Args: Record<string, never>
        Returns: undefined
      }
      calendar_connection_status: {
        Args: Record<string, never>
        Returns: { user_id: string; address: string; status: MailboxStatus; connected_at: string }[]
      }
      get_calendar_secret: {
        Args: { p_user_id: string }
        Returns: { address: string; refresh_token_enc: string; status: MailboxStatus }[]
      }
      update_calendar_connection: {
        Args: { p_user_id: string; p_refresh_token_enc?: string; p_status?: MailboxStatus }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

// Helper types
export type Pipeline = Database['public']['Tables']['pipelines']['Row']
export type Stage = Database['public']['Tables']['stages']['Row']
export type Lead = Database['public']['Tables']['leads']['Row']
export type TeamMember = Database['public']['Tables']['team_members']['Row']
export type Activity = Database['public']['Tables']['activities']['Row']
export type Task = Database['public']['Tables']['tasks']['Row']

export type LeadInsert = Database['public']['Tables']['leads']['Insert']
export type LeadUpdate = Database['public']['Tables']['leads']['Update']
export type ActivityInsert = Database['public']['Tables']['activities']['Insert']
export type TaskInsert = Database['public']['Tables']['tasks']['Insert']
export type TaskUpdate = Database['public']['Tables']['tasks']['Update']

export type Meeting = Database['public']['Tables']['meetings']['Row']
export type MeetingInsert = Database['public']['Tables']['meetings']['Insert']
export type MeetingUpdate = Database['public']['Tables']['meetings']['Update']
export type MeetingRole = Meeting['attendee_role']
export type BookingHost = Database['public']['Tables']['booking_hosts']['Row']
export type BookingSettings = Database['public']['Tables']['booking_settings']['Row']
export type MeetingWithLead = Meeting & {
  leads: Pick<Lead, 'id' | 'contact_name' | 'company_name' | 'stage_id'> | null
}

export type OutreachRun = Database['public']['Tables']['outreach_runs']['Row']
export type OutreachRunInsert = Database['public']['Tables']['outreach_runs']['Insert']
export type OutreachRunUpdate = Database['public']['Tables']['outreach_runs']['Update']
export type OutreachEmail = Database['public']['Tables']['outreach_emails']['Row']
export type OutreachEmailInsert = Database['public']['Tables']['outreach_emails']['Insert']
export type OutreachEmailUpdate = Database['public']['Tables']['outreach_emails']['Update']
export type OutreachMessage = Database['public']['Tables']['outreach_messages']['Row']
export type OutreachMessageInsert = Database['public']['Tables']['outreach_messages']['Insert']
export type OutreachMessageUpdate = Database['public']['Tables']['outreach_messages']['Update']
export type LeadSignal = Database['public']['Tables']['lead_signals']['Row']
export type LeadSignalInsert = Database['public']['Tables']['lead_signals']['Insert']
export type LeadSignalUpdate = Database['public']['Tables']['lead_signals']['Update']
export type Suppression = Database['public']['Tables']['suppression_list']['Row']
export type SuppressionInsert = Database['public']['Tables']['suppression_list']['Insert']
export type OutreachSetting = Database['public']['Tables']['outreach_settings']['Row']
export type DismissedLeadInsert = Database['public']['Tables']['dismissed_leads']['Insert']
export type CopyFeedback = Database['public']['Tables']['copy_feedback']['Row']
export type CopyFeedbackInsert = Database['public']['Tables']['copy_feedback']['Insert']

// Shape of each entry in outreach_emails.steps
export interface OutreachEmailStep {
  step: 1 | 2 | 3
  subject: string
  body: string
}
