-- Add Attendance Worksheet & Quizzes Worksheet publishable sheet kinds and expose sheet_kind to student cards

ALTER TABLE public.class_sheets
  DROP CONSTRAINT IF EXISTS class_sheets_sheet_kind_check;

ALTER TABLE public.class_sheets
  ADD CONSTRAINT class_sheets_sheet_kind_check
  CHECK (sheet_kind IN ('published', 'attendance', 'quizzes', 'imported'));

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
      COALESCE(p_school_id_col, ''), COALESCE(p_student_name_col, ''), (v_kind IN ('published', 'attendance', 'quizzes')), v_kind, v_next_order
    )
    RETURNING id INTO v_sheet_id;
  END IF;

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

REVOKE ALL ON FUNCTION public.get_my_grade_cards() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_grade_cards() TO authenticated;

REVOKE ALL ON FUNCTION public.import_class_sheet(UUID, UUID, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.import_class_sheet(UUID, UUID, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) TO authenticated;
