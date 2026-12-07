import apiClient from "./client";
import { getRecaptchaToken } from "../utils/recaptcha";

// What the upload box needs (enabled, size limits, accepted extensions).
export const getUploadLimits = () => apiClient.get("/videos/uploads/limits");

// Opens a resumable upload; the file itself goes straight to storage.
export const startUpload = async (payload) => {
  const recaptchaToken = await getRecaptchaToken("upload_video");
  return apiClient.post("/videos/uploads", payload, {
    headers: recaptchaToken ? { "X-Recaptcha-Token": recaptchaToken } : {},
  });
};

// Starts the analysis of a finished upload. Safe to repeat.
export const submitUpload = (uploadId) => apiClient.post(`/videos/uploads/${uploadId}/submit`);

export const cancelUpload = (uploadId) => apiClient.delete(`/videos/uploads/${uploadId}`);
