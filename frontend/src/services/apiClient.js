import axios from 'axios';

const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';

export const apiClient = axios.create({
  baseURL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const serverMessage = error.response?.data?.error?.message;
    const normalizedError = new Error(
      serverMessage || error.message || 'Unable to reach SmartServe API'
    );
    normalizedError.status = error.response?.status || null;
    normalizedError.code = error.response?.data?.error?.code || error.code || 'NETWORK_ERROR';
    return Promise.reject(normalizedError);
  }
);
