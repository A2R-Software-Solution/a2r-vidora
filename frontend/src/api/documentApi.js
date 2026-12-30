import apiClient from "./client";

export const getPdfLimits = () => apiClient.get("/documents/limits");

export const createDocument = (body) => apiClient.post("/documents", body);

export const listDocuments = (signal) => apiClient.get("/documents", { signal });

export const getDocument = (documentId) => apiClient.get(`/documents/${documentId}`);

export const deleteDocument = (documentId) => apiClient.delete(`/documents/${documentId}`);
