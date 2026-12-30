import apiClient from "./client";
import { LIBRARY_PAGE_SIZE, isRouteMissing, pageFromVideos } from "../utils/library";

// One page of the signed-in user's videos with their reels, newest first. A
// backend without /library still lists the videos, all at once and without reels.
export async function getLibraryPage(offset = 0, signal) {
  try {
    const { data } = await apiClient.get("/library", { params: { limit: LIBRARY_PAGE_SIZE, offset }, signal });
    return data;
  } catch (error) {
    if (!isRouteMissing(error)) throw error;
    const { data } = await apiClient.get("/videos", { signal });
    return pageFromVideos(data);
  }
}
