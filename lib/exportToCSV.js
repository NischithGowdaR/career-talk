import { saveAs } from 'file-saver';
import Papa from 'papaparse';
import { parseFeedback } from '@/lib/parseFeedback';

const exportToCSV = (candidates = []) => {
  const data = candidates.map((c) => {
    const fb = parseFeedback(c.conversation_transcript) || {};
    const rating = fb.rating || {};

    return {
      Name: c.fullname || c.userName || '',
      Email: c.email || c.userEmail || '',
      Score: fb.overallScore ?? 0,
      TechnicalSkills: rating.TechnicalSkills ?? 0,
      Communication: rating.Communication ?? 0,
      ProblemSolving: rating.ProblemSolving ?? 0,
      Experience: rating.Experience ?? 0,
      Behavioral: rating.Behavioral ?? 0,
      Thinking: rating.Thinking ?? 0,
      Recommendation: fb.Recommendation || '',
      RecommendationMessage: fb.RecommendationMessage || '',
      Summary: Array.isArray(fb.summary)
        ? fb.summary.join('; ')
        : fb.summary || '',
    };
  });

  const csv = Papa.unparse(data);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  saveAs(blob, 'candidates.csv');
};

export default exportToCSV;
