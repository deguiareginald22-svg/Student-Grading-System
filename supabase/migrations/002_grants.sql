-- Explicit table & function grants for authenticated role (RLS policies enforce row-level access)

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
GRANT EXECUTE ON FUNCTION public.get_my_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_grade_cards() TO authenticated;
GRANT EXECUTE ON FUNCTION public.import_class_sheet(UUID, UUID, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT, TEXT) TO authenticated;
