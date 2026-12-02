import { Navigate } from 'react-router-dom';
import { LMS_BASE } from './indusLms/lmsAccess';

/** Legacy route `/app/indus-lms-trainings` → new LMS hub. */
export default function IndusLmsTrainings() {
  return <Navigate to={LMS_BASE} replace />;
}
