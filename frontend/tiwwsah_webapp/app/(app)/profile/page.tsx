"use client";
import { UserRound } from "lucide-react";
import {useState, useEffect} from "react";
import {apiFetch} from "../../../lib/api-fetch";
import VoiceRecorder from "./voiceTraining";

export default function ProfilePage() {
    const [username, setUserName] = useState();
    const [verified, isVerified] = useState(false);
    const [firstName, setFirstName] = useState();
    const [lastName, setLastName] = useState();
    const[loaded, isLoaded] = useState(false);
    const[editing, isEditing] = useState(false);
    const[clicked, Clicked] = useState(false);
    const[voiceID, setID] = useState(null);
    const empty = "Loading...";

    async function loadUser() {
        try{
            isLoaded(false);
            const response = await apiFetch(`${process.env.NEXT_PUBLIC_API_URL}/api/v1/users/me`,"GET")
            if (!response.ok) {
                throw new Error("Unable to load profile");
            }
            const data = await response.json()
            setUserName(data.username);
            isVerified(data.verified);
            setFirstName(data.first_name);
            setLastName(data.last_name);
            isLoaded(true);
        }
        catch(ex){
            console.error(ex);
        }
    }

    function checkStatus() {
        if (verified) {return (<span>Verified</span>);}
        else {return(<span>Unverified</span>);}
    }

    useEffect(() => { loadUser(); }, []);
    //useEffect(() => {  }, [loaded]);

    function mainPage(){
        if (!editing){ return (information()); }
        else { return (updateProfile()); }
    }

    function updateProfile() {
        return (
            <div className="info_container">
                <div className="profile">
                    <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                    <button className="update_button"> Save Edits </button>
                </div>
                <div className="profile_info">
                    <b>Username:</b>
                    <br/>
                    <div className="profile_text">{username}</div>
                    <b>First Name:</b>
                    <br/>
                    <div className="profile_text">{firstName}</div>
                    <b>Last Name:</b>
                    <br/>
                    <div className="profile_text">{lastName}</div>
                    <b>Verification Status:</b>
                    <br/>
                    <div className="profile_text">{checkStatus()}</div>
                </div>
            </div>);
    }

    function voiceTraining(){
        if (!clicked) {return (
            <div>
                <button className="vt_button" onClick={() => Clicked(true)}>
                    Voice Training
                </button>
            </div>
        ); }
        else {
            return (
                <section>
                <div className="voice_training_section">
                    <VoiceRecorder/>
                    <br/>
                    <br/>
                </div>
                <br/>
                <button className="vt_button" onClick={() => Clicked(false)}>
                    Exit Voice Training
                </button>
                </section>
            );
        }
    }

    function information(){
        if (!loaded) {
            return (
                <section>
                <div className="info_container">
                    <div className="profile">
                        <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                        <button className="update_button"> Edit Profile </button>
                    </div>
                    <div className="profile_info">
                        <b>Username:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>First Name:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>Last Name:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                        <br/>
                        <b>Verification Status:</b>
                        <br/>
                        <div className="loading_profile_text">{empty}</div>
                    </div>
                </div>
                <div>{voiceTraining()}</div>
                </section>
            );
        }

        else {
            return (
                <section>
                <div className="info_container">
                    <div className="profile">
                        <div className="profile_icon"><UserRound aria-hidden="true"/></div>
                        <button className="update_button"> Edit Profile </button>
                    </div>
                    <div className="profile_info">
                        <b>Username:</b>
                        <br/>
                        <div className="profile_text">{username}</div>
                        <b>First Name:</b>
                        <br/>
                        <div className="profile_text">{firstName}</div>
                        <b>Last Name:</b>
                        <br/>
                        <div className="profile_text">{lastName}</div>
                        <b>Verification Status:</b>
                        <br/>
                        <div className="profile_text">{checkStatus()}</div>
                    </div>
                </div>
                <div>{voiceTraining()}</div>
                </section>
            );
        }
    }

  return (
      <section className="page">
          <header className="page-header">
              <div>
                  <h1>Profile</h1>
                  <p>Control how you're identified by others and review your verification status</p>
              </div>
          </header>
        <div className="profile_card">
            {information()}
        </div>
      </section>

  );
}

