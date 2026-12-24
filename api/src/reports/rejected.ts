/** Хэрэглэгчид ойлгомжтой, дахин оролдоод нэмэргүй алдаа (`report_runs.error`-ийн код). */
export class ReportRejected extends Error {
  constructor(readonly code: 'too_many_rows' | 'too_many_points' | 'timeout') {
    super(code);
    this.name = 'ReportRejected';
  }
}
