-- College Grade Portal - Initial Schema, RLS Policies, and Atomic RPCs

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Single authorized professor account
CREATE TABLE IF NOT EXISTS public.admin_users (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  auth_user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Global student identity
CREATE TABLE IF NOT EXISTS public.students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_students_school_id_norm
  ON public.students (LOWER(TRIM(school_id)));

-- 3. Student authentication account state (1-to-1 with students)
CREATE TABLE IF NOT EXISTS public.student_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID UNIQUE NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'not_activated'
    CHECK (status IN ('not_activated', 'active', 'pending_reactivation', 'deactivated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Classes
CREATE TABLE IF NOT EXISTS public.classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Worksheets inside classes (dynamic JSONB headers & visibility)
CREATE TABLE IF NOT EXISTS public.class_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  original_sheet_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  headers JSONB NOT NULL DEFAULT '[]'::jsonb,
  visible_columns JSONB NOT NULL DEFAULT '{}'::jsonb,
  school_id_col TEXT NOT NULL DEFAULT '',
  student_name_col TEXT NOT NULL DEFAULT '',
  is_student_display_sheet BOOLEAN NOT NULL DEFAULT FALSE,
  sheet_kind TEXT NOT NULL DEFAULT 'imported'
    CHECK (sheet_kind IN ('published', 'attendance', 'quizzes', 'imported')),
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_class_sheets_class_id ON public.class_sheets (class_id, sort_order);

-- 6. Class enrollments (class-specific membership)
CREATE TABLE IF NOT EXISTS public.class_student_enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_enrollments_student_id ON public.class_student_enrollments (student_id);

-- 7. Dynamic grade rows
CREATE TABLE IF NOT EXISTS public.grade_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_sheet_id UUID NOT NULL REFERENCES public.class_sheets(id) ON DELETE CASCADE,
  student_id UUID REFERENCES public.students(id) ON DELETE CASCADE,
  row_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  row_number INT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_sheet_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_grade_rows_sheet_order ON public.grade_rows (class_sheet_id, row_number);
CREATE INDEX IF NOT EXISTS idx_grade_rows_student_id ON public.grade_rows (student_id);

-- 8. Single-use hashed activation codes (+ server-encrypted value for professor export)
CREATE TABLE IF NOT EXISTS public.activation_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  code_encrypted TEXT,
  code_type TEXT NOT NULL CHECK (code_type IN ('initial', 'recovery')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activation_codes_student ON public.activation_codes (student_id);

-- 9. Excel import audit log
CREATE TABLE IF NOT EXISTS public.grade_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  storage_path TEXT,
  uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'completed'
);

-- 10. Rate limiting for activation/recovery attempts (service_role only)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  rate_key TEXT PRIMARY KEY,
  attempts INT NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ
);

-- Helper: check if current authenticated user is the single professor
CREATE OR REPLACE FUNCTION public.is_professor()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE auth_user_id = auth.uid()
  );
$$;

-- Enable Row Level Security on ALL tables
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_student_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grade_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activation_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grade_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;

-- Policies: admin_users (professor can read own row; no client writes)
CREATE POLICY admin_users_select_prof ON public.admin_users
  FOR SELECT TO authenticated
  USING (auth_user_id = auth.uid());

-- Policies: students
CREATE POLICY students_prof_all ON public.students
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

CREATE POLICY students_select_self ON public.students
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.student_accounts sa
      WHERE sa.student_id = students.id
        AND sa.auth_user_id = auth.uid()
        AND sa.status = 'active'
    )
  );

-- Policies: student_accounts
CREATE POLICY student_accounts_prof_all ON public.student_accounts
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

CREATE POLICY student_accounts_select_self ON public.student_accounts
  FOR SELECT TO authenticated
  USING (auth_user_id = auth.uid());

-- Policies: classes (professor only; students get class names via get_my_grade_cards RPC)
CREATE POLICY classes_prof_all ON public.classes
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

-- Policies: class_sheets (professor only; students never read raw headers/visible config directly)
CREATE POLICY class_sheets_prof_all ON public.class_sheets
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

-- Policies: class_student_enrollments (professor only)
CREATE POLICY enrollments_prof_all ON public.class_student_enrollments
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

-- Policies: grade_rows (professor only; hidden columns never exposed to students)
CREATE POLICY grade_rows_prof_all ON public.grade_rows
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

-- Policies: grade_imports (professor only)
CREATE POLICY grade_imports_prof_all ON public.grade_imports
  FOR ALL TO authenticated
  USING (public.is_professor())
  WITH CHECK (public.is_professor());

-- Note: activation_codes and auth_rate_limits intentionally have NO client RLS policies
-- (accessible only via service_role inside Edge Functions).

-- Private Storage bucket for original Excel uploads
INSERT INTO storage.buckets (id, name, public)
VALUES ('grade-uploads', 'grade-uploads', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY grade_uploads_prof_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'grade-uploads' AND public.is_professor());

CREATE POLICY grade_uploads_prof_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'grade-uploads' AND public.is_professor());

CREATE POLICY grade_uploads_prof_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'grade-uploads' AND public.is_professor());

CREATE POLICY grade_uploads_prof_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'grade-uploads' AND public.is_professor());

-- RPC: Resolve current authenticated user's role & profile
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_student RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('role', 'anonymous');
  END IF;

  IF EXISTS (SELECT 1 FROM public.admin_users WHERE auth_user_id = v_uid) THEN
    RETURN jsonb_build_object('role', 'professor');
  END IF;

  SELECT s.id, s.school_id, s.full_name, sa.status
  INTO v_student
  FROM public.student_accounts sa
  JOIN public.students s ON s.id = sa.student_id
  WHERE sa.auth_user_id = v_uid;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'role', 'student',
      'student', jsonb_build_object(
        'id', v_student.id,
        'school_id', v_student.school_id,
        'full_name', v_student.full_name,
        'status', v_student.status
      )
    );
  END IF;

  RETURN jsonb_build_object('role', 'unauthorized');
END;
$$;

-- RPC: Server-side column-filtered grade cards for authenticated active students
CREATE OR REPLACE FUNCTION public.get_my_grade_cards()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_student RECORD;
  v_cards JSONB := '[]'::jsonb;
  v_rec RECORD;
  v_fields JSONB;
  v_header JSONB;
  v_col_key TEXT;
  v_col_label TEXT;
  v_is_visible BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT s.id, s.school_id, s.full_name, sa.status
  INTO v_student
  FROM public.student_accounts sa
  JOIN public.students s ON s.id = sa.student_id
  WHERE sa.auth_user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student account not found';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Account is not active (status: %)', v_student.status;
  END IF;

  FOR v_rec IN
    SELECT
      cs.id AS sheet_id,
      c.id AS class_id,
      c.name AS class_name,
      cs.display_name AS sheet_name,
      cs.sheet_kind,
      cs.headers,
      cs.visible_columns,
      gr.row_data,
      gr.updated_at
    FROM public.grade_rows gr
    JOIN public.class_sheets cs ON cs.id = gr.class_sheet_id
    JOIN public.classes c ON c.id = cs.class_id
    WHERE gr.student_id = v_student.id
      AND c.archived_at IS NULL
      AND cs.is_student_display_sheet = TRUE
    ORDER BY c.name ASC, cs.sort_order ASC, cs.display_name ASC
  LOOP
    v_fields := '[]'::jsonb;

    FOR v_header IN SELECT * FROM jsonb_array_elements(v_rec.headers)
    LOOP
      v_col_key := v_header->>'key';
      v_col_label := v_header->>'label';
      v_is_visible := COALESCE((v_rec.visible_columns->>v_col_key)::boolean, FALSE);

      IF v_is_visible AND COALESCE(TRIM(v_col_label), '') <> '' THEN
        v_fields := v_fields || jsonb_build_array(
          jsonb_build_object(
            'label', v_col_label,
            'value', COALESCE(v_rec.row_data->>v_col_key, '')
          )
        );
      END IF;
    END LOOP;

    v_cards := v_cards || jsonb_build_array(
      jsonb_build_object(
        'sheet_id', v_rec.sheet_id,
        'class_id', v_rec.class_id,
        'class_name', v_rec.class_name,
        'sheet_name', v_rec.sheet_name,
        'sheet_kind', v_rec.sheet_kind,
        'student_name', v_student.full_name,
        'fields', v_fields,
        'updated_at', v_rec.updated_at
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'student', jsonb_build_object(
      'school_id', v_student.school_id,
      'full_name', v_student.full_name
    ),
    'cards', v_cards
  );
END;
$$;

-- RPC: Atomic Excel worksheet import/replace (professor only)
CREATE OR REPLACE FUNCTION public.import_class_sheet(
  p_class_id UUID,
  p_sheet_id UUID,
  p_original_sheet_name TEXT,
  p_display_name TEXT,
  p_headers JSONB,
  p_visible_columns JSONB,
  p_school_id_col TEXT,
  p_student_name_col TEXT,
  p_rows JSONB,
  p_filename TEXT,
  p_storage_path TEXT DEFAULT NULL,
  p_sheet_kind TEXT DEFAULT 'imported'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sheet_id UUID;
  v_next_order INT;
  v_row JSONB;
  v_school_id TEXT;
  v_full_name TEXT;
  v_student_id UUID;
  v_existing_visible JSONB;
  v_merged_visible JSONB;
  v_h JSONB;
  v_key TEXT;
  v_kind TEXT := CASE
    WHEN p_sheet_kind IN ('published', 'attendance', 'quizzes') THEN p_sheet_kind
    ELSE 'imported'
  END;
BEGIN
  IF NOT public.is_professor() THEN
    RAISE EXCEPTION 'Unauthorized: professor access required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.classes WHERE id = p_class_id) THEN
    RAISE EXCEPTION 'Class not found';
  END IF;

  IF p_sheet_id IS NOT NULL THEN
    SELECT id, visible_columns INTO v_sheet_id, v_existing_visible
    FROM public.class_sheets
    WHERE id = p_sheet_id AND class_id = p_class_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target worksheet not found in this class';
    END IF;

    -- Preserve matching visibility settings where keys still exist
    v_merged_visible := p_visible_columns;
    IF v_existing_visible IS NOT NULL THEN
      FOR v_h IN SELECT * FROM jsonb_array_elements(p_headers)
      LOOP
        v_key := v_h->>'key';
        IF v_existing_visible ? v_key THEN
          v_merged_visible := jsonb_set(v_merged_visible, ARRAY[v_key], v_existing_visible->v_key);
        END IF;
      END LOOP;
    END IF;

    UPDATE public.class_sheets
    SET original_sheet_name = p_original_sheet_name,
        display_name = p_display_name,
        headers = p_headers,
        visible_columns = v_merged_visible,
        school_id_col = COALESCE(p_school_id_col, ''),
        student_name_col = COALESCE(p_student_name_col, ''),
        sheet_kind = v_kind,
        updated_at = NOW()
    WHERE id = v_sheet_id;

    DELETE FROM public.grade_rows WHERE class_sheet_id = v_sheet_id;
  ELSE
    SELECT COALESCE(MAX(sort_order), -1) + 1 INTO v_next_order
    FROM public.class_sheets
    WHERE class_id = p_class_id;

    INSERT INTO public.class_sheets (
      class_id, original_sheet_name, display_name, headers, visible_columns,
      school_id_col, student_name_col, is_student_display_sheet, sheet_kind, sort_order
    )
    VALUES (
      p_class_id, p_original_sheet_name, p_display_name, p_headers, p_visible_columns,
      COALESCE(p_school_id_col, ''), COALESCE(p_student_name_col, ''), (v_kind = 'published'), v_kind, v_next_order
    )
    RETURNING id INTO v_sheet_id;
  END IF;

  -- Upsert students (when School ID is present), match by name fallback, and insert grade rows
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_school_id := TRIM(COALESCE(v_row->>'school_id', ''));
    v_full_name := TRIM(COALESCE(v_row->>'full_name', ''));
    v_student_id := NULL;

    IF v_school_id <> '' THEN
      SELECT id INTO v_student_id
      FROM public.students
      WHERE LOWER(TRIM(school_id)) = LOWER(v_school_id);

      IF NOT FOUND THEN
        INSERT INTO public.students (school_id, full_name)
        VALUES (v_school_id, CASE WHEN v_full_name <> '' THEN v_full_name ELSE v_school_id END)
        RETURNING id INTO v_student_id;

        INSERT INTO public.student_accounts (student_id, status)
        VALUES (v_student_id, 'not_activated')
        ON CONFLICT (student_id) DO NOTHING;
      ELSE
        IF v_full_name <> '' THEN
          UPDATE public.students
          SET full_name = v_full_name, updated_at = NOW()
          WHERE id = v_student_id;
        END IF;
      END IF;

      INSERT INTO public.class_student_enrollments (class_id, student_id)
      VALUES (p_class_id, v_student_id)
      ON CONFLICT (class_id, student_id) DO NOTHING;
    ELSIF v_full_name <> '' THEN
      SELECT s.id INTO v_student_id
      FROM public.class_student_enrollments cse
      JOIN public.students s ON s.id = cse.student_id
      WHERE cse.class_id = p_class_id
        AND LOWER(TRIM(s.full_name)) = LOWER(v_full_name)
      LIMIT 1;
    END IF;

    IF v_student_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.grade_rows
      WHERE class_sheet_id = v_sheet_id AND student_id = v_student_id
    ) THEN
      v_student_id := NULL;
    END IF;

    INSERT INTO public.grade_rows (class_sheet_id, student_id, row_data, row_number)
    VALUES (
      v_sheet_id,
      v_student_id,
      COALESCE(v_row->'row_data', '{}'::jsonb),
      COALESCE((v_row->>'row_number')::int, 1)
    );
  END LOOP;

  INSERT INTO public.grade_imports (class_id, filename, storage_path, uploaded_by, status)
  VALUES (p_class_id, p_filename, p_storage_path, auth.uid(), 'completed');

  RETURN v_sheet_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_role() TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_grade_cards() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_grade_cards() TO authenticated;

REVOKE ALL ON FUNCTION public.import_class_sheet(UUID, UUID, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.import_class_sheet(UUID, UUID, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) TO authenticated;

-- Helper for Edge Functions (service_role) to safely find student by normalized school_id
CREATE OR REPLACE FUNCTION public.find_student_by_school_id(p_school_id TEXT)
RETURNS TABLE(id UUID, school_id TEXT, full_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.school_id, s.full_name
  FROM public.students s
  WHERE LOWER(TRIM(s.school_id)) = LOWER(TRIM(p_school_id))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_student_by_school_id(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_student_by_school_id(TEXT) TO service_role;

-- Explicit schema, table, and helper function grants (RLS still enforces professor/student access)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.admin_users TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.classes,
  public.class_sheets,
  public.class_student_enrollments,
  public.grade_rows,
  public.grade_imports,
  public.students,
  public.student_accounts
TO authenticated;
REVOKE ALL ON TABLE public.activation_codes, public.auth_rate_limits FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_professor() TO authenticated;
