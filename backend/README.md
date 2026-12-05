## Backend and API

The backend of this application is built using Node.js and Express, and it provides a RESTful API for managing movies, bookings, and user authentication. The backend uses MongoDB as the database to store data.

## Running the Backend with Docker

To run the backend server using Docker, navigate to the `movie-booking-app/` directory and execute the following command in Git Bash:

```sh
. up.sh
```

## API Endpoints

The REST API provides the following endpoints:

### Authentication

- **Register a new user**

  - **POST** `/auth/register`
  - Request body:
    ```json
    {
      "name": "John Doe",
      "email": "johndoe@example.com",
      "password": "password123",
      "phone": "1234567890"
    }
    ```
  - Responses:
    - `201`: User registered successfully
    - `400`: Invalid input

- **Login a user**
  - **POST** `/auth/login`
  - Request body:
    ```json
    {
      "email": "johndoe@example.com",
      "password": "password123"
    }
    ```
  - Responses:
    - `200`: Login successful
    - `401`: Unauthorized

### Movies

- **Get a list of movies**

  - **GET** `/movies`
  - Responses:
    - `200`: A list of movies

- **Get details of a specific movie**

  - **GET** `/movies/{movieId}`
  - Parameters:
    - `movieId` (string): ID of the movie
  - Responses:
    - `200`: Movie details
    - `404`: Movie not found

- **Add a new movie**

  - **POST** `/movies`
  - Request body:
    ```json
    {
      "title": "The Dark Knight",
      "description": "A gripping tale of Batman's fight against the Joker.",
      "releaseDate": "2008-07-18",
      "duration": 152,
      "genre": "Action"
    }
    ```
  - Responses:
    - `201`: Movie added successfully
    - `400`: Invalid input

- **Update an existing movie**

  - **PUT** `/movies/{movieId}`
  - Parameters:
    - `movieId` (string): ID of the movie
  - Request body:
    ```json
    {
      "title": "The Dark Knight",
      "description": "A gripping tale of Batman's fight against the Joker.",
      "releaseDate": "2008-07-18",
      "duration": 152,
      "genre": "Action"
    }
    ```
  - Responses:
    - `200`: Movie updated successfully
    - `400`: Invalid input
    - `404`: Movie not found

- **Delete a movie**
  - **DELETE** `/movies/{movieId}`
  - Parameters:
    - `movieId` (string): ID of the movie
  - Responses:
    - `204`: Movie deleted successfully
    - `404`: Movie not found

### Bookings

- **Get details of a specific booking**

  - **GET** `/bookings/{bookingId}`
  - Parameters:
    - `bookingId` (string): ID of the booking
  - Responses:
    - `200`: Booking details

- **Hold seats**
  - **POST** `/booking/session` starts a hold, **PUT** `/booking/session/{sessionId}` changes its seats, **DELETE** `/booking/session/{sessionId}` gives them back.
  - A hold lasts 5 minutes from when it starts. Changing seats doesn't extend it.
  - Responses: `200`, `400` for bad input or a seat someone else holds, `429` when a limit is hit (see Limits in the main README).

- **Create a booking**
  - **POST** `/booking`
  - Request body:
    ```json
    {
      "sessionId": "hold_0b7c4e8e-5d1f-4c55-9a59-2f8f0a9a1c11",
      "movieId": "640f1b7e7c50b02b4c8cfc03",
      "showtimeId": "640f1b7e7c50b02b4c8cfc05",
      "seats": [{ "seatNumber": "A1" }, { "seatNumber": "A2" }],
      "adultTickets": 2,
      "childTickets": 0
    }
    ```
  - The seats must be exactly the ones on the hold named by `sessionId`, and the hold must belong to the caller.
  - Responses:
    - `201`: Booking created, status `PENDING` until paid
    - `400`: Invalid input
    - `429`: Over a per-showing booking limit

### Security

The API uses Bearer Authentication with JWT (JSON Web Tokens). The `Authorization` header should be included in requests to protected endpoints, with the token prefixed by "Bearer ":

```
Authorization: Bearer <token>
```
