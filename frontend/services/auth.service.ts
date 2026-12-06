export interface User {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
  createdAt: string;
  firstName?: string;
  lastName?: string;
}

export interface AuthResponse {
  success: boolean;
  message: string;
  user?: User;
  access?: string;
  refresh?: string;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api';

class AuthService {
  private readonly CURRENT_USER_KEY = 'counsellingAi_currentUser';
  private readonly ACCESS_TOKEN_KEY = 'counsellingAi_accessToken';
  private readonly REFRESH_TOKEN_KEY = 'counsellingAi_refreshToken';

  private async request<T>(endpoint: string, options: RequestInit & { skipAuth?: boolean } = {}): Promise<T> {
    const { skipAuth, headers: customHeaders, ...fetchOptions } = options;
    const url = `${API_BASE_URL}${endpoint}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(customHeaders as Record<string, string> || {}),
    };

    if (!skipAuth) {
      const accessToken = this.getAccessToken();
      if (accessToken) {
        headers['Authorization'] = `Bearer ${accessToken}`;
      }
    }

    const response = await fetch(url, {
      ...fetchOptions,
      headers,
    });

    // Handle empty bodies (e.g. DRF returns 204 No Content for logout/delete)
    const text = await response.text();
    
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      // If response is not JSON (e.g. HTML error page from server)
      if (!response.ok) {
        throw new Error(`Server error: ${response.status} ${response.statusText}`);
      }
      // If OK but not JSON, return empty object
      data = {};
    }

    if (!response.ok) {
      throw new Error(data.error || data.message || data.detail || data.non_field_errors?.[0] || `Request failed: ${response.status}`);
    }

    return data;
  }

  getAccessToken(): string | null {
    return localStorage.getItem(this.ACCESS_TOKEN_KEY);
  }

  getRefreshToken(): string | null {
    return localStorage.getItem(this.REFRESH_TOKEN_KEY);
  }

  private setTokens(access: string, refresh: string): void {
    localStorage.setItem(this.ACCESS_TOKEN_KEY, access);
    localStorage.setItem(this.REFRESH_TOKEN_KEY, refresh);
  }

  private clearTokens(): void {
    localStorage.removeItem(this.ACCESS_TOKEN_KEY);
    localStorage.removeItem(this.REFRESH_TOKEN_KEY);
  }

  /**
   * Register a new user
   */
  async signup(email: string, password: string, name: string): Promise<AuthResponse> {
    // Split name into first and last name
    const nameParts = name.trim().split(' ');
    const first_name = nameParts[0] || '';
    const last_name = nameParts.slice(1).join(' ') || '';

    try {
      const data = await this.request<AuthResponse>('/auth/users/register/', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          email: email.toLowerCase(),
          password,
          first_name,
          last_name,
        }),
      });
      
      if (data.access && data.refresh) {
        this.setTokens(data.access, data.refresh);
      }

      // Fetch current user using the NEW access token
      const userData = await this.request<Record<string, unknown>>('/auth/users/me/', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${data.access}`,
        },
      });

      if (userData) {
        this.setCurrentUser(this.mapDjangoUser(userData));
      }

      return { success: true, message: 'Account created successfully', user: this.getCurrentUser()! };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Registration failed';
      return { success: false, message };
    }
  }

  /**
   * Login user
   */
  async login(email: string, password: string): Promise<AuthResponse> {
    try {
      const data = await this.request<{ access: string; refresh: string }>('/auth/token/', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          email: email.toLowerCase(),
          password,
        }),
      });

      if (data.access && data.refresh) {
        this.setTokens(data.access, data.refresh);
      }

      // Fetch current user using the NEW access token
      const userData = await this.request<Record<string, unknown>>('/auth/users/me/', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${data.access}`,
        },
      });

      if (userData) {
        this.setCurrentUser(this.mapDjangoUser(userData));
      }

      return { success: true, message: 'Login successful', user: this.getCurrentUser()!, access: data.access, refresh: data.refresh };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Login failed';
      return { success: false, message };
    }
  }

  /**
   * Logout
   */
  async logout(): Promise<void> {
    try {
      await this.request('/auth/users/logout/', {
        method: 'POST',
      });
    } catch {
      // Ignore logout errors
    } finally {
      this.clearTokens();
      localStorage.removeItem(this.CURRENT_USER_KEY);
    }
  }

  /**
   * Get current user
   */
  getCurrentUser(): User | null {
    const userStr = localStorage.getItem(this.CURRENT_USER_KEY);
    if (!userStr) return null;
    try {
      return JSON.parse(userStr) as User;
    } catch {
      return null;
    }
  }

  /**
   * Set current user
   */
  private setCurrentUser(user: User): void {
    localStorage.setItem(this.CURRENT_USER_KEY, JSON.stringify(user));
  }

  /**
   * Check if authenticated
   */
  isAuthenticated(): boolean {
    return this.getCurrentUser() !== null && this.getAccessToken() !== null;
  }

  /**
   * Check if admin
   */
  isAdmin(): boolean {
    const user = this.getCurrentUser();
    return user?.role === 'admin';
  }

  /**
   * Refresh access token
   */
  async refreshAccessToken(): Promise<boolean> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) return false;

    try {
      const data = await this.request<{ access: string }>('/auth/token/refresh/', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ refresh: refreshToken }),
      });

      if (data.access) {
        localStorage.setItem(this.ACCESS_TOKEN_KEY, data.access);
        return true;
      }
      return false;
    } catch {
      this.clearTokens();
      localStorage.removeItem(this.CURRENT_USER_KEY);
      return false;
    }
  }

  /**
   * Change password
   */
  async changePassword(oldPassword: string, newPassword: string): Promise<AuthResponse> {
    try {
      await this.request('/auth/users/change_password/', {
        method: 'POST',
        body: JSON.stringify({
          old_password: oldPassword,
          new_password: newPassword,
        }),
      });
      return { success: true, message: 'Password changed successfully' };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to change password';
      return { success: false, message };
    }
  }

  /**
   * Delete account
   */
  async deleteAccount(password: string): Promise<AuthResponse> {
    try {
      await this.request('/auth/users/me/', {
        method: 'DELETE',
        body: JSON.stringify({ password }),
      });
      this.logout();
      return { success: true, message: 'Account deleted successfully' };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to delete account';
      return { success: false, message };
    }
  }

  /**
   * Get all users (admin)
   */
  async getAllUsers(): Promise<User[]> {
    try {
      // DRF paginates list endpoints: { count, next, previous, results }
      const data = await this.request<
        Record<string, unknown>[] | { results?: Record<string, unknown>[] }
      >('/auth/users/', {
        method: 'GET',
      });
      const users = Array.isArray(data) ? data : data.results ?? [];
      return users.map((user) => this.mapDjangoUser(user));
    } catch {
      return [];
    }
  }

  /**
   * Create a new user (admin)
   *
   * Note: uses the public register endpoint — the backend currently has no
   * endpoint that sets is_staff/is_superuser, so the created user is a
   * regular user until promoted in Django admin.
   */
  async createAdminUser(
    name: string,
    email: string,
    password: string
  ): Promise<{ success: boolean; message?: string; error?: string }> {
    const nameParts = name.trim().split(' ');
    const first_name = nameParts[0] || '';
    const last_name = nameParts.slice(1).join(' ') || '';

    try {
      await this.request('/auth/users/register/', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          email: email.toLowerCase(),
          password,
          first_name,
          last_name,
        }),
      });
      return { success: true, message: 'Admin user created successfully' };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to create admin user';
      return { success: false, error: message };
    }
  }

  /**
   * Delete a user by ID (admin)
   */
  async deleteUser(userId: string): Promise<{ success: boolean; message?: string }> {
    try {
      await this.request(`/auth/users/${userId}/`, {
        method: 'DELETE',
      });
      return { success: true, message: 'User deleted' };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to delete user';
      return { success: false, message };
    }
  }

  /**
   * Map Django user to frontend User type
   */
  private mapDjangoUser(djangoUser: Record<string, unknown>): User {
    return {
      id: djangoUser.id as string,
      email: djangoUser.email as string,
      name: djangoUser.first_name && djangoUser.last_name
        ? `${djangoUser.first_name} ${djangoUser.last_name}`.trim()
        : djangoUser.email as string,
      firstName: djangoUser.first_name as string,
      lastName: djangoUser.last_name as string,
      role: djangoUser.is_superuser || djangoUser.is_staff ? 'admin' : 'user',
      createdAt: djangoUser.created_at as string,
    };
  }
}

// Singleton export (matches project pattern)
export const authService = new AuthService();